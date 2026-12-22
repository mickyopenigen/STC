// Op batches for canvas actions: one user action = one batch (ARCHITECTURE §9); layout ops live in
// view/layout.ts. These only read the
// model to name targets; core validates and applies. There are deliberately no builders for physical
// elements (D23): nothing here takes a tbl_/col_ id or writes the `physical` section.
import { uniqueId } from '@stc/core/query';
import type { Attribute, Diagram, DiagramNode, Layer, LogicalType, ModelDoc, ModelObject, ModelOp, ModelOpBatch, ObjectPhysicalization, Relationship, RelationshipPhysicalization, Vvl } from '@stc/schema';

export type ElementKind = 'object' | 'attribute' | 'relationship';

/** D49's closed set, for the type picker. */
export const LOGICAL_TYPES = ['string', 'integer', 'bigint', 'decimal', 'boolean', 'date', 'timestamp', 'timestamp_tz', 'binary', 'uuid'] as const satisfies readonly LogicalType[];

const UPDATE = { object: 'updateObject', attribute: 'updateAttribute', relationship: 'updateRelationship' } as const;

/** With `tag` (a filtered diagram's first tag), the new object carries it, so it stays on the diagram it was added to. */
export const addObject = (name: string, layer: Layer, tag?: string): ModelOpBatch => [{ op: 'addObject', name, layers: [layer], ...(tag ? { fields: { tags: [tag] } } : {}) }];

/** The id core gives a new object of this name, to place it in the batch that adds it. */
export const newObjectId = (doc: ModelDoc, name: string): string => uniqueId('obj', name, new Set(doc.objects.map((o) => o.id)));

/** Tags typed as comma-separated text: trimmed, empties and duplicates dropped (core rejects those; it sorts). */
export const parseTags = (text: string): string[] => [...new Set(text.split(',').map((t) => t.trim()).filter(Boolean))];

/** `base`, or "`base` 2", 3, … when taken (case-insensitively, as physical names compare). */
function unusedName(base: string, names: readonly string[]): string {
  const taken = new Set(names.map((n) => n.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** "New object", or "New object 2", 3, … when taken. */
export const newObjectName = (doc: ModelDoc): string => unusedName('New object', doc.objects.map((o) => o.name));
/** "New attribute", or "New attribute 2", 3, … when the object already has one. */
export const newAttributeName = (o: Pick<ModelObject, 'attributes'>): string => unusedName('New attribute', o.attributes.map((a) => a.name));

/** Removes the object together with its local relationships (and their fkOf declarations) and diagram placements, which would otherwise block it. */
export function removeObject(doc: ModelDoc, id: string): ModelOpBatch {
  return [
    ...doc.relationships.filter((r) => r.from === id || r.to === id).flatMap((r) => removeRelationship(doc, r.id)),
    ...doc.diagrams
      .filter((d) => d.nodes.some((n) => n.ref === id))
      .map((d): ModelOp => ({ op: 'setLayout', diagramId: d.id, nodes: d.nodes.filter((n) => n.ref !== id) })),
    { op: 'removeObject', id },
  ];
}

export const addAttribute = (objectId: string, name: string, logicalType: LogicalType, fields?: { precision: number; scale: number }): ModelOpBatch => [
  { op: 'addAttribute', objectId, name, logicalType, ...(fields ? { fields } : {}) },
];

/** The decimal(precision, scale) a new decimal gets unless the user says otherwise. */
export const DECIMAL_DEFAULT = { precision: 18, scale: 2 } as const;

/**
 * A type change as one op that keeps the attribute schema-valid: decimal requires precision and scale (kept
 * if present, else DECIMAL_DEFAULT); other types forbid them, and only string allows length.
 */
export function setType(a: Pick<Attribute, 'id' | 'length' | 'precision' | 'scale'>, logicalType: LogicalType): ModelOpBatch {
  const decimal = logicalType === 'decimal';
  const set = decimal ? { logicalType, precision: a.precision ?? DECIMAL_DEFAULT.precision, scale: a.scale ?? DECIMAL_DEFAULT.scale } : { logicalType };
  const unset = (['precision', 'scale', 'length'] as const).filter((k) => a[k] !== undefined && (k === 'length' ? logicalType !== 'string' : !decimal));
  const [first, ...rest] = unset;
  return [{ op: 'updateAttribute', id: a.id, set, ...(first ? { unset: [first, ...rest] } : {}) }];
}

/**
 * Removes the attribute after dropping it from fkOf.attr declarations naming it
 * (the fkOf keeps its relationship). Any other reference (rules, physicalization params) still makes core refuse.
 */
export function removeAttribute(doc: ModelDoc, id: string): ModelOpBatch {
  const ops: ModelOp[] = [];
  for (const o of doc.objects) {
    for (const a of o.attributes)
      if (a.fkOf?.attr === id) ops.push(...setField('attribute', a.id, 'fkOf', { relationship: a.fkOf.relationship }));
  }
  return [...ops, { op: 'removeAttribute', id }];
}
export const moveAttribute = (id: string, objectId: string, index: number): ModelOpBatch => [{ op: 'moveAttribute', id, toObjectId: objectId, index }];

/** Sets one field, or unsets it when `value` is undefined. A VVL goes through assignVvl. */
export function setField(kind: ElementKind, id: string, key: string, value: unknown): ModelOpBatch {
  if (kind === 'attribute' && key === 'vvlRef') return [{ op: 'assignVvl', attributeId: id, vvlRef: (value as string | undefined) ?? null }];
  return [(value === undefined ? { op: UPDATE[kind], id, unset: [key] } : { op: UPDATE[kind], id, set: { [key]: value } }) as ModelOp];
}

export const setLayers = (id: string, layers: [Layer, ...Layer[]]): ModelOpBatch => [{ op: 'setLayers', id, layers }];

/** One end of a connect gesture: an object, or one of its attributes (the attribute's owner wins). */
export interface ConnectEnd {
  object: string;
  attr?: string;
}

/**
 * A 1:N relationship with the parent on the one side (`from`, SPEC §6), so the child holds the FK. Each parent has
 * zero or more; each child belongs to exactly one (#220). Named after child, then parent; no pattern (D62). With a
 * child attribute, that attribute is declared as the FK (fkOf, D43) of the parent's key, in the same batch.
 */
export function connect(doc: ModelDoc, child: ConnectEnd, parent: ConnectEnd): ModelOpBatch {
  const owner = (e: ConnectEnd): string => (e.attr && doc.objects.find((o) => o.attributes.some((a) => a.id === e.attr))?.id) || e.object;
  const [to, from] = [owner(child), owner(parent)];
  const name = [to, from].map((id) => doc.objects.find((o) => o.id === id)?.name ?? id).join(' ');
  const id = uniqueId('rel', name, new Set(doc.relationships.map((r) => r.id)));
  const add: ModelOp = { op: 'addRelationship', id, name, from, to, cardinality: '1:N', fromOptional: true, toOptional: false };
  if (!child.attr) return [add];
  return [add, { op: 'updateAttribute', id: child.attr, set: { fkOf: { relationship: id, ...(parent.attr ? { attr: parent.attr } : {}) } } }];
}

/** Removes the relationship after unsetting every fkOf that declares an attribute as its FK (which would block it). */
export function removeRelationship(doc: ModelDoc, id: string): ModelOpBatch {
  const fks = doc.objects.flatMap((o) => o.attributes.filter((a) => a.fkOf?.relationship === id));
  return [...fks.flatMap((a) => setField('attribute', a.id, 'fkOf', undefined)), { op: 'removeRelationship', id }];
}

/** Attributes declaring the relationship's FK (fkOf); while any does, core refuses a swap (FK_ATTRIBUTE_INVALID: wrong side). */
export const fkDeclarers = (doc: ModelDoc, relId: string): Attribute[] => doc.objects.flatMap((o) => o.attributes.filter((a) => a.fkOf?.relationship === relId));

/** Swaps from and to, so the other object holds the FK; each optionality flag moves with its end (D58). */
export function swapDirection(r: Relationship): ModelOpBatch {
  const set = { from: r.to, to: r.from, ...(r.toOptional !== undefined ? { fromOptional: r.toOptional } : {}), ...(r.fromOptional !== undefined ? { toOptional: r.fromOptional } : {}) };
  const unset = [...(r.toOptional === undefined && r.fromOptional !== undefined ? ['fromOptional' as const] : []), ...(r.fromOptional === undefined && r.toOptional !== undefined ? ['toOptional' as const] : [])];
  const [first, ...rest] = unset;
  return [{ op: 'updateRelationship', id: r.id, set, ...(first ? { unset: [first, ...rest] } : {}) }];
}

/** For a link just drawn the wrong way round (#210): the objects trade places and the sentence keeps its counts. */
export const redrawReversed = (r: Relationship): ModelOpBatch => [{ op: 'updateRelationship', id: r.id, set: { from: r.to, to: r.from } }];

/** A new diagram seeded with `nodes`; core assigns the `dgm_` id from the name. */
export const addDiagram = (name: string, nodes: DiagramNode[], tags: string[] = []): ModelOpBatch => [{ op: 'addDiagram', name, nodes, ...(tags.length ? { tags } : {}) }];

/** A diagram's new name and tag filter as one updateDiagram (empty tags clear the filter); nothing when neither changed. */
export function editDiagram(d: Pick<Diagram, 'id' | 'name' | 'tags'>, name: string, tags: string[]): ModelOpBatch {
  const tagsChanged = [...tags].sort().join('\n') !== (d.tags ?? []).join('\n');
  const set = { ...(name !== d.name ? { name } : {}), ...(tagsChanged && tags.length ? { tags } : {}) };
  const unset = tagsChanged && !tags.length;
  if (!Object.keys(set).length && !unset) return [];
  return [{ op: 'updateDiagram', id: d.id, ...(Object.keys(set).length ? { set } : {}), ...(unset ? { unset: ['tags' as const] } : {}) }];
}

export const setPhysicalization = (target: string, physicalization: ObjectPhysicalization | RelationshipPhysicalization | null): ModelOpBatch => [
  { op: 'setPhysicalization', target, physicalization },
];

/**
 * Pasted lines as one batch: "CODE - Label" (spaces around the dash), CODE<tab>Label, or a code alone. A tab wins
 * over a dash. Lines that cannot be added (no code, or a code already listed or repeated) come back in `skipped`.
 */
export function addVvlValues(v: Pick<Vvl, 'id' | 'values'>, text: string): { ops: ModelOp[]; skipped: string[] } {
  const listed = new Set(v.values.map((x) => x.code));
  const added = new Set<string>();
  const ops: ModelOp[] = [];
  const skipped: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    const sep = /\t/.exec(line) ?? /(?:^|\s)[-–—](?:\s|$)/.exec(line);
    const code = (sep ? line.slice(0, sep.index) : line).trim();
    const label = sep ? line.slice(sep.index + sep[0].length).trim().replace(/\t+/g, ' ') : '';
    if (!code) skipped.push(`"${line.trim()}" (no code)`);
    else if (listed.has(code)) skipped.push(`${code} (already in the list)`);
    else if (added.has(code)) skipped.push(`${code} (repeated)`);
    else {
      added.add(code);
      ops.push({ op: 'addVvlValue', vvlId: v.id, code, ...(label ? { fields: { label } } : {}) });
    }
  }
  return { ops, skipped };
}
