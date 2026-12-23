// What a rename does to table and column names (D79). Shared by the CLI and the canvas; it only reads the model.
import type { ModelDoc, ModelObject, ModelOp, PhysicalObject } from '@stc/schema';
import { applyOps } from '../doc/engine.js';
import type { OpContext } from '../doc/kind.js';
import { modelKind } from '../model/kind.js';
import { physicalize } from '../physicalize/engine.js';
import { patternOf } from '../physicalize/patterns/subtype.js';
import { fkMappings } from '../query/index.js';
import type { RegistryView } from '../registry/view.js';

/** A table or column that gets another name. Its ID stays the same. */
export interface PhysicalRename {
  kind: 'table' | 'column';
  id: string;
  /** The table's name before; for a column, the table it is in. */
  table: string;
  from: string;
  to: string;
}

/** Tables and columns of `before` that have another name in `after`, in document order; new and removed ones are not renames. */
export function physicalRenames(before: readonly PhysicalObject[], after: readonly PhysicalObject[]): PhysicalRename[] {
  const names = new Map(after.flatMap((t) => [t, ...t.columns].map((x) => [x.id, x.name])));
  return before.flatMap((t) =>
    [t, ...t.columns].flatMap((x): PhysicalRename[] => {
      const to = names.get(x.id);
      return to === undefined || to === x.name ? [] : [{ kind: x === t ? 'table' : 'column', id: x.id, table: t.name, from: x.name, to }];
    }),
  );
}

/** Every stored table and column that `ops` give another name; none when they do not apply. */
export function batchRenames(doc: ModelDoc, ops: readonly ModelOp[], ctx: OpContext = {}): PhysicalRename[] {
  const r = applyOps(doc, ops, modelKind, ctx);
  return r.ok ? physicalRenames(doc.physical, physicalize(r.doc, ctx.registry).physical) : [];
}

/** The model after a rename batch: the new name, and any change of name pins that goes with it. */
const applied = (doc: ModelDoc, ops: readonly ModelOp[]): ModelDoc =>
  ops.reduce((d, op) => {
    const edit = <T extends { id: string }>(x: T): T => {
      if (op.op === 'setPhysicalization') return op.target === x.id ? { ...x, physicalization: op.physicalization ?? undefined } : x;
      return 'set' in op && 'id' in op && op.id === x.id ? { ...x, ...op.set } : x;
    };
    return { ...d, objects: d.objects.map((o) => ({ ...edit(o), attributes: o.attributes.map(edit) })), relationships: d.relationships.map(edit) };
  }, doc);

/**
 * The stored tables and columns that the rename `ops` would rename, those of the renamed element itself first. Only what the batch itself changes counts.
 * Without a registry, columns that come from its links are read from the stored section: see `linkRenames`.
 */
export function previewRename(doc: ModelDoc, ops: readonly ModelOp[], registry?: RegistryView): PhysicalRename[] {
  const after = physicalize(applied(doc, ops), registry).physical;
  const changed = new Set(physicalRenames(physicalize(doc, registry).physical, after).map((r) => r.id));
  const renames = physicalRenames(doc.physical, after).filter((r) => changed.has(r.id));
  if (!registry) renames.push(...linkRenames(doc.physical, after, renames));
  const own = ownNames(doc, (ops[0] as Rename).id, renames);
  return [...own, ...renames.filter((r) => !own.includes(r))];
}

/**
 * Foreign key columns of registry links, which only a registry can generate again: one that has the name of the
 * column it references took it from there, so it follows that column's rename.
 */
function linkRenames(stored: readonly PhysicalObject[], after: readonly PhysicalObject[], renames: readonly PhysicalRename[]): PhysicalRename[] {
  const generated = new Set(after.flatMap((t) => t.columns.map((c) => c.id)));
  return stored.flatMap((t) =>
    (t.foreignKeys ?? []).flatMap((f) =>
      f.columns.flatMap((id, k): PhysicalRename[] => {
        const target = renames.find((r) => r.id === f.references.columns[k]);
        const name = t.columns.find((c) => c.id === id)?.name;
        return target && name === target.from && !generated.has(id) ? [{ kind: 'column', id, table: t.name, from: name, to: target.to }] : [];
      }),
    ),
  );
}

/** Of `renames`, the element's own table, column or surrogate key column. */
function ownNames(doc: ModelDoc, id: string, renames: readonly PhysicalRename[]): PhysicalRename[] {
  const object = doc.objects.find((o) => o.id === id || o.attributes.some((a) => a.id === id));
  return renames.filter((r) => {
    const t = doc.physical.find((x) => x.id === r.id || x.columns.some((c) => c.id === r.id))!;
    if (r.kind === 'table') return t.realizes[0] === id;
    const c = t.columns.find((x) => x.id === r.id)!;
    // A kind's own table repeats its supertype's key column, which follows the pinned one.
    return c.realizes === id ? !!object && t.realizes.includes(object.id) : object?.id === id && c.role === 'surrogateKey' && t.realizes[0] === id;
  });
}

type Rename = Extract<ModelOp, { op: 'updateObject' | 'updateAttribute' | 'updateRelationship' | 'updateVvl' }>;

/**
 * What renaming one element does to the stored names, and the ops that go
 * in the same batch to keep every one of them: pins for its table, column or surrogate key (foreign key columns named
 * after a pinned key follow it), then for foreign key columns named after the element itself.
 */
export function renameEffect(doc: ModelDoc, op: Rename, registry?: RegistryView): { renames: PhysicalRename[]; keep: ModelOp[] } {
  const { id } = op;
  const renames = previewRename(doc, [op], registry);
  const object = doc.objects.find((o) => o.id === id || o.attributes.some((a) => a.id === id));
  const own = ownNames(doc, id, renames);
  const keep = object && own.length ? [pinObject(doc, object, id, own)] : [];
  const left = renames.length ? previewRename(doc, [op, ...keep], registry) : [];
  if (left.length) keep.push(...pinRelationships(doc, id, left));
  return { renames, keep };
}

function pinObject(doc: ModelDoc, object: ModelObject, id: string, own: readonly PhysicalRename[]): ModelOp {
  const params = { ...object.physicalization?.params };
  for (const r of own) {
    if (r.kind === 'table') params.tableName = r.from;
    // Without a strategy anywhere, only a table with history has a surrogate key, and it is an identity.
    else if (object.id === id) params.surrogateKey = { strategy: 'identity', ...(params.surrogateKey ?? doc.settings.surrogateKey), name: r.from };
    else {
      const columns = params.columns ?? [];
      const pin = { ...columns.find((c) => c.attr === id), attr: id, physicalName: r.from };
      params.columns = columns.some((c) => c.attr === id) ? columns.map((c) => (c.attr === id ? pin : c)) : [...columns, pin];
    }
  }
  return { op: 'setPhysicalization', target: object.id, physicalization: { pattern: patternOf(object, doc.objects), ...object.physicalization, params } };
}

function pinRelationships(doc: ModelDoc, id: string, renames: readonly PhysicalRename[]): ModelOp[] {
  const mappings = fkMappings(doc);
  return doc.relationships.flatMap((rel): ModelOp[] => {
    const m = mappings.get(rel.id);
    const table = rel.id === id ? renames.find((r) => r.kind === 'table') : undefined;
    const pins = (m?.ends ?? []).flatMap(({ end, pairs }) =>
      pairs
        .filter((p) => renames.some((r) => r.kind === 'column' && r.table === m!.table && r.from === p.column))
        .map((p) => ({ end, ...(p.key.kind === 'businessKey' ? { attr: p.key.attr } : {}), name: p.column })),
    );
    if (!table && !pins.length) return [];
    const old = rel.physicalization?.params;
    const params = { ...old, ...(table ? { tableName: table.from } : {}), ...(pins.length ? { fkColumns: [...(old?.fkColumns ?? []), ...pins] } : {}) };
    return [{ op: 'setPhysicalization', target: rel.id, physicalization: { ...rel.physicalization, params } }];
  });
}
