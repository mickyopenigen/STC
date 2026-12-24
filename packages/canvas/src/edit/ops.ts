// Op batches for canvas actions: one user action = one batch (ARCHITECTURE §9); layout ops live in
// view/layout.ts. These only read the
// model to name targets; core validates and applies. There are deliberately no builders for physical
// elements (D23): nothing here takes a tbl_/col_ id or writes the `physical` section.
import { fkMappings, keepIdentifying, kindEffect, patternOf, physicalName, rootOf, uniqueId } from '@stc/core/query';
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

/** Still the name it was added with, so not a name anyone uses yet. */
export const isPlaceholder = (name: string): boolean => /^New (object|attribute)( \d+)?$/.test(name);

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

export type NewAttributeFields = Partial<Pick<Attribute, 'length' | 'precision' | 'scale' | 'keyRole'>>;

export const addAttribute = (objectId: string, name: string, logicalType: LogicalType, fields: NewAttributeFields = {}): ModelOpBatch => [
  { op: 'addAttribute', objectId, name, logicalType, ...(Object.keys(fields).length ? { fields } : {}) },
];

/** The decimal(precision, scale) a new decimal gets unless the user says otherwise. */
export const DECIMAL_DEFAULT = { precision: 18, scale: 2 } as const;

/** A type as the canvas shows it (typeLabel): `date`, `string(3)`, `decimal(18,2)`. Undefined when it is not one. */
function parseType(text: string): { logicalType: LogicalType; fields: NewAttributeFields } | undefined {
  const m = /^(\w+)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?$/.exec(text);
  const logicalType = LOGICAL_TYPES.find((t) => t === m?.[1]!.toLowerCase());
  if (!m || !logicalType) return undefined;
  if (m[2] === undefined) return { logicalType, fields: logicalType === 'decimal' ? { ...DECIMAL_DEFAULT } : {} };
  if (Number(m[2]) < 1) return undefined;
  if (logicalType === 'decimal') return { logicalType, fields: { precision: Number(m[2]), scale: Number(m[3] ?? 0) } };
  return logicalType === 'string' && m[3] === undefined ? { logicalType, fields: { length: Number(m[2]) } } : undefined;
}

export interface TypedAttribute {
  name: string;
  /** Only when the line gives one. */
  logicalType?: LogicalType;
  fields: NewAttributeFields;
}

/**
 * The attribute-name shorthand (#215), one attribute per line: `due_date: date`, `loan_number*` (part of the primary
 * key), `loan_number*: string(16)`. The last colon starts the type. Add nothing while there are `problems`.
 */
export function parseAttributes(text: string): { attributes: TypedAttribute[]; problems: string[] } {
  const attributes: TypedAttribute[] = [];
  const problems: string[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const at = lines.length > 1 ? `Line ${i + 1}: ` : '';
    const colon = line.lastIndexOf(':');
    const typeText = colon < 0 ? '' : line.slice(colon + 1).trim();
    const left = (colon < 0 ? line : line.slice(0, colon)).trim();
    const name = left.replace(/\s*\*$/, '');
    const type = parseType(typeText);
    if (!name) problems.push(`${at}there is no attribute name in "${line.trim()}".`);
    else if (colon >= 0 && !type)
      problems.push(`${at}${typeText ? `"${typeText}" is not a type` : `there is no type after "${left}:"`}. Use ${LOGICAL_TYPES.join(', ')}, with a size only as in string(16) or decimal(18,2).`);
    else attributes.push({ name, ...(type ? { logicalType: type.logicalType } : {}), fields: { ...type?.fields, ...(name !== left ? { keyRole: 'primary' } : {}) } });
  }
  return { attributes, problems };
}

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
 * Removes the attribute after dropping it from fkOf.attr declarations naming it: the fkOf keeps its relationship when
 * the key had only this attribute, and goes when it had more (which one it means would be unclear, D75). Any other reference (rules, physicalization params) still makes core refuse.
 */
export function removeAttribute(doc: ModelDoc, id: string): ModelOpBatch {
  const ops: ModelOp[] = [];
  const composite = (doc.objects.find((o) => o.attributes.some((a) => a.id === id))?.attributes.filter((a) => a.keyRole === 'primary').length ?? 0) > 1;
  for (const o of doc.objects) {
    for (const a of o.attributes)
      if (a.fkOf?.attr === id) ops.push(...setField('attribute', a.id, 'fkOf', composite ? undefined : { relationship: a.fkOf.relationship }));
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
 * zero or more; each child belongs to exactly one (#220), or at most one
 * when an object links to itself: the top of a tree has no parent (#261). Named after child, then parent; no pattern (D62). With a
 * child attribute, that attribute is declared as the FK (fkOf, D43) of the parent's key, in the same batch. When the
 * parent's key has several attributes and none was picked, it stands for the one with its name and type, or for none.
 */
export function connect(doc: ModelDoc, child: ConnectEnd, parent: ConnectEnd): ModelOpBatch {
  const owner = (e: ConnectEnd): string => (e.attr && doc.objects.find((o) => o.attributes.some((a) => a.id === e.attr))?.id) || e.object;
  const [to, from] = [owner(child), owner(parent)];
  const name = [to, from].map((id) => doc.objects.find((o) => o.id === id)?.name ?? id).join(' ');
  const id = uniqueId('rel', name, new Set(doc.relationships.map((r) => r.id)));
  const add: ModelOp = { op: 'addRelationship', id, name, from, to, cardinality: '1:N', fromOptional: true, toOptional: from === to };
  if (!child.attr) return [add];
  let attr = parent.attr;
  if (!attr) {
    const rel: Relationship = { id, name, from, to, cardinality: '1:N' };
    const pairs = fkMappings({ ...doc, relationships: [...doc.relationships, rel] }).get(id)?.ends[0]?.pairs ?? [];
    if (pairs.length > 1) {
      const all = doc.objects.flatMap((o) => o.attributes);
      const from = all.find((a) => a.id === child.attr);
      const keys = pairs.flatMap((p) => all.filter((a) => p.key.kind === 'businessKey' && a.id === p.key.attr));
      attr = keys.find((k) => k.logicalType === from?.logicalType && physicalName(k.name) === physicalName(from.name))?.id;
      if (!attr) return [add];
    }
  }
  return [add, { op: 'updateAttribute', id: child.attr, set: { fkOf: { relationship: id, ...(attr ? { attr } : {}) } } }];
}

/** The batch with the relationship it adds called `name`: its id, and an fkOf that refers to it, follow. */
export function nameLink(doc: ModelDoc, ops: readonly ModelOp[], name: string): ModelOp[] {
  const old = ops.find((o) => o.op === 'addRelationship')?.id;
  const id = uniqueId('rel', name, new Set(doc.relationships.map((r) => r.id)));
  return ops.map((o): ModelOp => {
    if (o.op === 'addRelationship') return { ...o, id, name };
    if (o.op === 'updateAttribute' && o.set?.fkOf && o.set.fkOf.relationship === old) return { ...o, set: { ...o.set, fkOf: { ...o.set.fkOf, relationship: id } } };
    return o;
  });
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

/** Unset, or 1:1 when params or history must stay (core's own quick fix sets 1:1). */
export const toOneToOne = (id: string, phys: ObjectPhysicalization): ModelOpBatch =>
  setPhysicalization(id, Object.keys(phys).length > 1 ? { ...phys, pattern: '1:1' } : null);

/** `ops`, and what keeps the links in their child's key there when a parent starts to keep history (#296), as one batch. */
export const keeping = (doc: ModelDoc, ops: ModelOpBatch): ModelOpBatch => [...ops, ...keepIdentifying(doc, ops)] as ModelOpBatch;

/**
 * Makes the objects kinds of `supertype`, or of nothing, in one batch (#152, D70, #309). The root of the supertype's tree
 * stores its kinds: `stored` says which and how when this gives it its first. Core's kindEffect gives those pattern changes, as in `stc set`.
 * The root of a tree the objects leave stops storing kinds, in the same batch, once it has none left (#224): core ignores
 * a subtype.* pattern without kinds, with a warning. A pattern with params that is not in `gave` (root id to the pattern
 * this gesture set) is the user's own and stays.
 */
export function setSupertype(doc: ModelDoc, ids: readonly string[], supertype: string | undefined, gave?: ReadonlyMap<string, string>): { ops: ModelOpBatch; stored?: { root: ModelObject; pattern: string; written: boolean } } {
  const moved = doc.objects.filter((o) => ids.includes(o.id) && o.supertype !== supertype);
  const after = doc.objects.map((o) => (moved.includes(o) ? { ...o, supertype } : o));
  const orphaned = [...new Set(moved.map((o) => rootOf(o, doc.objects)))].filter((root) => {
    const was = root.physicalization;
    return (
      was?.pattern.startsWith('subtype.') && (!was.params || gave?.get(root.id) === was.pattern) &&
      moved.some((o) => o !== root && rootOf(o, doc.objects) === root) &&
      !after.some((o) => o.id !== root.id && o.layers.includes('logical') && rootOf(o, after).id === root.id)
    );
  });
  const ops: ModelOp[] = [...moved.flatMap((o) => setField('object', o.id, 'supertype', supertype)), ...orphaned.flatMap((root) => toOneToOne(root.id, root.physicalization!))];
  const effects = supertype ? moved.map((o) => kindEffect(doc, o.id, supertype)) : [];
  // Each effect is worked out on its own; the first one decides how a root stores its first kinds.
  const targetOf = (op: ModelOp) => (op.op === 'setPhysicalization' ? op.target : undefined);
  const targets = new Set(ops.map(targetOf));
  for (const op of effects.flatMap((e) => e.ops)) {
    if (targets.has(targetOf(op))) continue;
    targets.add(targetOf(op));
    ops.push(op);
  }
  const { root, pattern } = effects[0] ?? {};
  return { ops: keeping(doc, ops as ModelOpBatch), ...(root && pattern ? { stored: { root, pattern, written: targets.has(root.id) } } : {}) };
}

/** The root whose one table the object is stored in, if it is a kind in one: that root's history setting decides for it (D68). */
export function rolledInto(doc: ModelDoc, o: ModelObject): ModelObject | undefined {
  const root = rootOf(o, doc.objects);
  return root !== o && patternOf(root, doc.objects) === 'subtype.rollup' ? root : undefined;
}

/** Turns history on or off for the objects that have it otherwise, in one batch. */
export function setHistory(doc: ModelDoc, ids: readonly string[], history: ObjectPhysicalization['history']): ModelOpBatch {
  const ops = doc.objects
    .filter((o) => ids.includes(o.id) && o.physicalization?.history !== history)
    .flatMap((o) => {
      const next: ObjectPhysicalization = { ...o.physicalization, pattern: patternOf(o, doc.objects), history };
      if (history === undefined) delete next.history;
      return setPhysicalization(o.id, next);
    });
  return keeping(doc, ops as ModelOpBatch);
}

/** A new, empty code list named after the attribute and attached to it, as one batch (#312); `ref` is the id it gets. */
export function newCodeList(doc: ModelDoc, a: Pick<Attribute, 'id' | 'name'>): { ref: string; ops: ModelOpBatch } {
  const name = unusedName(a.name, doc.vvls.map((v) => v.name));
  const ref = uniqueId('vvl', name, new Set(doc.vvls.map((v) => v.id)));
  return { ref, ops: [{ op: 'addVvl', id: ref, name }, { op: 'assignVvl', attributeId: a.id, vvlRef: ref }] };
}

/** `CODE<tab>Label<tab>Description` in parts; a tab never enters a code or a label. */
export function splitValue(line: string): { code: string; label: string; description: string } {
  const [code = '', label = '', ...description] = line.split('\t').map((s) => s.trim());
  return { code, label, description: description.filter(Boolean).join(' ') };
}

export const addVvlValue = (vvlId: string, code: string, label: string, description: string): ModelOp => ({
  op: 'addVvlValue',
  vvlId,
  code,
  ...(label || description ? { fields: { ...(label ? { label } : {}), ...(description ? { description } : {}) } } : {}),
});

/**
 * Pasted lines as one batch: "CODE - Label" (spaces around the dash), CODE<tab>Label<tab>Description, or a code alone.
 * A tab wins over a dash. Lines that cannot be added (no code, or a code already listed or repeated) come back in `skipped`.
 */
export function addVvlValues(v: Pick<Vvl, 'id' | 'values'>, text: string): { ops: ModelOp[]; skipped: string[] } {
  const listed = new Set(v.values.map((x) => x.code));
  const added = new Set<string>();
  const ops: ModelOp[] = [];
  const skipped: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    const { code, label, description } = splitValue(line.includes('\t') ? line : line.replace(/(?:^|\s)[-–—](?:\s|$)/, '\t'));
    if (!code) skipped.push(`"${line.trim()}" (no code)`);
    else if (listed.has(code)) skipped.push(`${code} (already in the list)`);
    else if (added.has(code)) skipped.push(`${code} (repeated)`);
    else {
      added.add(code);
      ops.push(addVvlValue(v.id, code, label, description));
    }
  }
  return { ops, skipped };
}
