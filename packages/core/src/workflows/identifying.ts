// The identifying gesture (D75, #217): make a relationship's foreign key part of the child's key, or stop it. Shared by
// the canvas and the CLI. It only reads the model: core applies the ops, as one batch.
import type { Attribute, ModelDoc, ModelObject, ModelOp, PhysicalObject, Relationship, RelationshipPhysicalization } from '@stc/schema';
import type { OpDef } from '../doc/kind.js';
import { uniqueId } from '../ids/slug.js';
import { modelOps } from '../model/ops/index.js';
import { physicalize } from '../physicalize/engine.js';
import { physicalName } from '../physicalize/naming.js';
import { pinMatches } from '../physicalize/patterns/bridge.js';
import { patternOf, realizedBySupertype, rootOf } from '../physicalize/patterns/subtype.js';
import { physicalType, SURROGATE_TYPE } from '../physicalize/types.js';
import { fkMappings, type FkPair } from '../query/index.js';

interface Plan {
  rel: Relationship;
  parent: ModelObject;
  child: ModelObject;
  /** The relationship's, referencing the parent's business key when the parent keeps history. */
  physicalization: RelationshipPhysicalization;
  /** One per key column of the parent. */
  pairs: FkPair[];
  /** The child's table. */
  table: PhysicalObject;
}

const keyOf = (p: FkPair): string | undefined => (p.key.kind === 'businessKey' ? p.key.attr : undefined);

/** What the FK must reference to be part of the child's key, or why it cannot be. */
function plan(doc: ModelDoc, relId: string): Plan | { blocked: string } {
  const rel = doc.relationships.find((r) => r.id === relId);
  const parent = doc.objects.find((o) => o.id === rel?.from);
  const child = doc.objects.find((o) => o.id === rel?.to);
  if (!rel || !parent || !child) return { blocked: 'The relationship or one of its objects does not exist.' };
  if (rel.cardinality === 'M:N' || rel.physicalization?.pattern === 'bridge') return { blocked: `A table of its own links ${parent.name} and ${child.name}, so neither holds the other's key.` };
  const conceptual = [parent, child].find((o) => !o.layers.includes('logical'));
  if (conceptual) return { blocked: `${conceptual.name} is not on the logical layer, so it has no table and no key.` };
  if (realizedBySupertype(child, doc.objects)) return { blocked: `${child.name} is a kind of ${rootOf(child, doc.objects).name}, so it already has ${rootOf(child, doc.objects).name}'s key.` };

  // The surrogate key of a table with history names one version, so only the business key identifies the parent (D75).
  const mapped = (physicalization: RelationshipPhysicalization): { pairs: FkPair[]; tables: PhysicalObject[]; perVersion: boolean } => {
    const at = { ...doc, relationships: doc.relationships.map((r) => (r === rel ? { ...r, physicalization } : r)) };
    const tables = physicalize(at).physical;
    const pairs = fkMappings(at, tables).get(relId)?.ends[0]?.pairs ?? [];
    const columns = tables.find((t) => t.realizes.includes(parent.id))?.columns ?? [];
    return { pairs, tables, perVersion: columns.some((c) => c.role === 'validFrom') && columns.some((c) => c.role === 'surrogateKey' && c.name === pairs[0]?.references.column) };
  };
  let physicalization = rel.physicalization ?? {};
  let m = mapped(physicalization);
  if (m.perVersion) {
    physicalization = { ...physicalization, params: { ...physicalization.params, fkReferences: 'businessKey' } };
    m = mapped(physicalization);
    if (m.perVersion) return { blocked: `${parent.name} keeps history but has no primary key attribute, so nothing about it stays the same from version to version. Give ${parent.name} a primary key attribute first.` };
  }
  if (!m.pairs.length) return { blocked: `${parent.name} has no key yet. Give it a primary key attribute first.` };

  // The parent's key must not come from the child: each would wait for the other.
  const mappings = fkMappings(doc);
  const all = doc.objects.flatMap((o) => o.attributes);
  const seen = new Set<string>();
  for (const pair of m.pairs) {
    for (let id = keyOf(pair); id !== undefined && !seen.has(id); ) {
      seen.add(id);
      if (child.attributes.some((a) => a.id === id))
        return { blocked: parent === child ? `${child.name} is linked to itself, and a row's key cannot come from another row's key.` : `${parent.name}'s key comes from ${child.name}, so ${child.name}'s key cannot come from ${parent.name}.` };
      const fkOf = all.find((a) => a.id === id)?.fkOf;
      const up = fkOf && mappings.get(fkOf.relationship)?.ends[0]?.pairs[0];
      id = fkOf?.attr ?? (up && keyOf(up));
    }
  }
  return { rel, parent, child, physicalization, pairs: m.pairs, table: m.tables.find((t) => t.realizes.includes(child.id))! };
}

/** Why the relationship's foreign key cannot become part of the child's key, in plain words with names; undefined when it can. */
export function identifyingBlocked(doc: ModelDoc, relId: string): string | undefined {
  const p = plan(doc, relId);
  return 'blocked' in p ? p.blocked : undefined;
}

/**
 * The ops, for one batch, that make every FK column of a relationship part of the child's key, or none of them (D75).
 *
 * On: one primary attribute declares each column (the one that already does, a plain one with its name and type, or a
 * new one), the parent becomes mandatory, and a parent with history is referenced by its business key.
 * Links further down that are part of their child's key take the longer key too.
 * Off: only the key role goes. The attributes and their FK stay, and so does the business-key reference, which their
 * fkOf names. No ops when nothing would change, or when on is not possible (`identifyingBlocked` says why).
 * A column shared with another link (D75) is one column, so its key role is the same for both.
 */
export function setIdentifying(doc: ModelDoc, relId: string, on: boolean): ModelOp[] {
  const before = fkMappings(doc);
  if (!on) {
    const inKey = before.get(relId)?.keyAttributes ?? [];
    const ids = doc.objects.flatMap((o) => o.attributes.filter((a) => a.keyRole === 'primary' && (a.fkOf?.relationship === relId || inKey.includes(a.id))).map((a) => a.id));
    return [...ids.map((id): ModelOp => ({ op: 'updateAttribute', id, unset: ['keyRole'] })), ...releaseBelow(doc, ids)];
  }
  // A longer key travels down: a link further down that was part of its child's key still is.
  const out: ModelOp[] = [];
  const links = new Set([relId]);
  for (const id of links) {
    const ops = turnOn(doc, id);
    if (!ops.length) continue;
    out.push(...ops);
    doc = applied(doc, ops);
    const child = doc.relationships.find((r) => r.id === id)!.to;
    for (const r of doc.relationships) {
      const from = doc.objects.find((o) => o.id === r.from);
      if (from && (from.id === child || rootOf(from, doc.objects).id === child) && before.get(r.id)?.identifying === 'yes') links.add(r.id);
    }
  }
  return out;
}

/**
 * The ops to add to a batch that makes a parent keep history (its own, or that of the object it becomes a kind of), so
 * the links in their child's key stay there (#296): each now references the business key, as when it is turned on later.
 * An attribute that only held the parent's surrogate key goes. A parent without a business key is left as it is.
 */
export function keepIdentifying(doc: ModelDoc, ops: readonly ModelOp[]): ModelOp[] {
  const before = fkMappings(doc);
  const out: ModelOp[] = [];
  let now = applied(doc, ops);
  const add = (more: ModelOp[]): void => {
    out.push(...more);
    now = applied(now, more);
  };
  const lost = new Set(doc.relationships.map((r) => r.id).filter((id) => before.get(id)?.identifying === 'yes'));
  const longer = new Set<string>(); // objects whose key changed here: the links below them follow
  for (let size = -1; size !== lost.size; ) {
    size = lost.size;
    for (const id of lost) {
      const rel = now.relationships.find((r) => r.id === id);
      const parent = now.objects.find((o) => o.id === rel?.from);
      if (!rel || !parent || fkMappings(now).get(id)?.identifying === 'yes') continue;
      if (![parent, rootOf(parent, now.objects)].some((o) => o.physicalization?.history || longer.has(o.id)) || 'blocked' in plan(now, id)) continue;
      // An fkOf without attr means the parent's only key, and that is another one now.
      const attr = keyOf(before.get(id)!.ends[0]!.pairs[0]!);
      for (const a of now.objects.find((o) => o.id === rel.to)!.attributes.filter((x) => x.fkOf?.relationship === id && x.fkOf.attr === undefined)) {
        add(attr !== undefined ? [{ op: 'updateAttribute', id: a.id, set: { fkOf: { relationship: id, attr } } }] : [{ op: 'updateAttribute', id: a.id, unset: a.keyRole ? ['fkOf', 'keyRole'] : ['fkOf'] }, ...releaseBelow(now, [a.id])]);
      }
      add(setIdentifying(now, id, true));
      lost.delete(id);
      longer.add(rel.to);
    }
  }
  // What only held the surrogate key: a name and a type, as the gesture made it, that nothing refers to.
  const held = new Set<string>();
  const inKey = doc.objects.flatMap((o) => o.attributes.filter((a) => a.keyRole === 'primary' && a.fkOf));
  for (let size = -1; size !== held.size; ) {
    size = held.size;
    for (const { id, fkOf } of inKey) {
      if (fkOf!.attr !== undefined ? held.has(fkOf!.attr) : before.get(fkOf!.relationship)?.ends[0]?.pairs[0]?.key.kind === 'surrogateKey') held.add(id);
    }
  }
  for (const a of now.objects.flatMap((o) => o.attributes)) {
    if (held.has(a.id) && Object.keys(a).every((k) => ['id', 'name', 'logicalType'].includes(k)) && JSON.stringify({ ...now, physical: [] }).split(`"${a.id}"`).length === 2) add([{ op: 'removeAttribute', id: a.id }]);
  }
  return out;
}

/** `doc` with the ops applied, unchecked: only to look ahead. Core checks the whole batch when it applies it. */
const applied = (doc: ModelDoc, ops: readonly ModelOp[]): ModelDoc => ops.reduce((d, op) => (modelOps[op.op] as OpDef<ModelDoc, ModelOp, ModelOp>).apply(d, op, {}), doc);

function turnOn(doc: ModelDoc, relId: string): ModelOp[] {
  const p = plan(doc, relId);
  if ('blocked' in p) return [];
  const { rel, parent, child, pairs, table } = p;
  const ns = doc.settings.namingStandard;
  const all = doc.objects.flatMap((o) => o.attributes);
  const columnOf = (a: Attribute) => table.columns.find((c) => c.realizes === a.id);
  const isOwnKey = (a: Attribute): boolean => a.keyRole === 'primary' && !a.fkOf;
  const pins = p.physicalization.params?.fkColumns ?? [];
  const ops: ModelOp[] = [];

  // The attribute that already stands for each column.
  const declared = child.attributes.filter((a) => a.fkOf?.relationship === relId);
  const used = new Set<string>();
  const found = pairs.map((pair) => {
    const attr = keyOf(pair);
    const pin = pins.find((x) => pinMatches(x, { end: 'from', modelId: doc.model.id }, attr));
    const names = [pair.column, pin?.name ?? pair.references.column].map((n) => n.toLowerCase());
    const a =
      declared.find((x) => (x.fkOf!.attr !== undefined ? x.fkOf!.attr === attr : pairs.length === 1 && columnOf(x)?.physicalType === pair.references.type)) ??
      child.attributes.find((x) => x.fkOf && columnOf(x)?.name === pair.column) ?? // shared with another link
      child.attributes.find((x) => {
        const c = columnOf(x);
        if (x.fkOf || used.has(x.id) || !c || !names.includes(c.name.toLowerCase()) || c.physicalType !== pair.references.type) return false;
        // Not the only key of a child with many rows per parent: that is its own key, though both may be called "id".
        return !isOwnKey(x) || rel.cardinality === '1:1' || child.attributes.some((y) => y !== x && !used.has(y.id) && isOwnKey(y));
      });
    if (a) used.add(a.id);
    return a;
  });
  // Declared for a key this link no longer references (the per-version surrogate): a plain attribute again.
  const stale = declared.filter((a) => !used.has(a.id));
  ops.push(...stale.map((a): ModelOp => ({ op: 'updateAttribute', id: a.id, unset: a.keyRole ? ['fkOf', 'keyRole'] : ['fkOf'] })), ...releaseBelow(doc, stale.map((a) => a.id)));

  const ids = new Set(all.map((a) => a.id));
  const names = new Set(child.attributes.map((a) => physicalName(a.name, ns).toLowerCase()));
  const firstOwn = child.attributes.findIndex(isOwnKey);
  let index = firstOwn < 0 ? child.attributes.reduce((n, a, i) => (a.keyRole === 'primary' ? i + 1 : n), 0) : firstOwn;
  const own = (rootOf(parent, doc.objects).physicalization?.params?.surrogateKey ?? doc.settings.surrogateKey)?.strategy;
  const strategy = own === undefined || own === 'none' ? 'identity' : own;
  const columns: { attr: string; physicalName?: string; physicalType?: string }[] = [];
  pairs.forEach((pair, k) => {
    const attr = keyOf(pair);
    const fkOf = { relationship: relId, ...(attr !== undefined && { attr }) };
    const a = found[k];
    if (a) {
      const set = { ...(a.keyRole !== 'primary' && { keyRole: 'primary' as const }), ...(!a.fkOf && { fkOf }) };
      const unset = a.nullable ? { unset: ['nullable' as const] as ['nullable'] } : {};
      if (Object.keys(set).length || a.nullable) ops.push({ op: 'updateAttribute', id: a.id, ...(Object.keys(set).length > 0 && { set }), ...unset });
      return;
    }
    const key = all.find((x) => x.id === attr);
    // A surrogate key is no attribute: its column gives the name, and its strategy the type. Kinds share the root's key.
    const { logicalType, length, precision, scale } = key ?? { logicalType: SURROGATE_TYPE[strategy] };
    const sizes = { ...(length !== undefined && { length }), ...(precision !== undefined && { precision }), ...(scale !== undefined && { scale }) };
    const base = key?.name ?? pair.references.column.replace(/_/g, ' ');
    let name = base;
    for (let n = 1; names.has(physicalName(name, ns).toLowerCase()); n++) name = `${parent.name} ${base}${n > 1 ? ` ${n}` : ''}`;
    names.add(physicalName(name, ns).toLowerCase());
    const id = uniqueId('att', name, ids);
    ids.add(id);
    // In the order of the parent's key: before the attribute of a later column that is in the key already.
    const later = child.attributes.findIndex((x) => x.keyRole === 'primary' && found.indexOf(x) > k);
    const added = ops.filter((o) => o.op === 'addAttribute').length;
    ops.push({ op: 'addAttribute', objectId: child.id, id, name, logicalType, index: later < 0 ? index++ : Math.min(index++, later + added), fields: { ...sizes, keyRole: 'primary', fkOf } });
    // The column keeps the name and type it has now, unless another column of the child has that name.
    const clash = table.columns.some((c) => c.role !== 'foreignKey' && c.name.toLowerCase() === pair.column.toLowerCase());
    const over = {
      ...(!clash && physicalName(name, ns) !== pair.column && { physicalName: pair.column }),
      ...(physicalType({ logicalType, ...sizes }, doc.settings) !== pair.references.type && { physicalType: pair.references.type }),
    };
    if (Object.keys(over).length) columns.push({ attr: id, ...over });
  });
  if (columns.length) {
    const phys = child.physicalization ?? { pattern: patternOf(child, doc.objects) };
    ops.push({ op: 'setPhysicalization', target: child.id, physicalization: { ...phys, params: { ...phys.params, columns: [...(phys.params?.columns ?? []), ...columns] } } });
  }

  // The attributes name the columns now, so a pin would name them twice.
  const { fkColumns = [], ...params } = p.physicalization.params ?? {};
  const left = fkColumns.filter((x) => x.end !== 'from');
  if (left.length < fkColumns.length || params.fkReferences !== rel.physicalization?.params?.fkReferences) {
    const next = { ...params, ...(left.length > 0 && { fkColumns: left }) };
    ops.push({ op: 'setPhysicalization', target: relId, physicalization: Object.keys(next).length ? { params: next } : null });
  }
  if (rel.toOptional !== false) ops.push({ op: 'updateRelationship', id: relId, set: { toOptional: false } });

  // An attribute further down that declares the FK to the child's only key attribute may leave out which one; now it must say.
  if (found.some((a) => a?.keyRole !== 'primary')) {
    for (const [other, { bridge, ends }] of fkMappings(doc)) {
      const pair = ends[0]?.pairs[0];
      const attr = pair && keyOf(pair);
      const a = pair?.name.kind === 'fkOf' && !bridge && other !== relId ? all.find((x) => x.id === (pair.name as { attr: string }).attr) : undefined;
      if (a && a.fkOf!.attr === undefined && child.attributes.some((x) => x.id === attr)) ops.push({ op: 'updateAttribute', id: a.id, set: { fkOf: { relationship: other, attr: attr! } } });
    }
  }

  // Another link from the child to the same parent got its column's name to tell the two apart. It keeps that name.
  const [was, now] = [fkMappings(doc), fkMappings(applied(doc, ops))];
  for (const r of doc.relationships) {
    if (r === rel || r.to !== child.id || was.get(r.id)?.bridge) continue;
    const renamed = (was.get(r.id)?.ends[0]?.pairs ?? []).filter((x) => x.name.kind === 'role' && now.get(r.id)?.ends[0]?.pairs.some((y) => keyOf(y) === keyOf(x) && y.column !== x.column));
    if (!renamed.length) continue;
    const pin = renamed.map((x) => ({ end: 'from' as const, ...(keyOf(x) !== undefined && { attr: keyOf(x) }), name: x.column }));
    ops.push({ op: 'setPhysicalization', target: r.id, physicalization: { ...r.physicalization, params: { ...r.physicalization?.params, fkColumns: [...(r.physicalization?.params?.fkColumns ?? []), ...pin] } } });
  }
  return ops;
}

/** `ids` leave their object's key: an attribute further down that takes its value from one of them no longer can, so it becomes a plain attribute. */
function releaseBelow(doc: ModelDoc, ids: readonly string[]): ModelOp[] {
  const all = doc.objects.flatMap((o) => o.attributes);
  const done = new Set(ids);
  const ops: ModelOp[] = [];
  for (const id of done) {
    for (const a of all) {
      if (a.fkOf?.attr !== id || done.has(a.id)) continue;
      ops.push({ op: 'updateAttribute', id: a.id, unset: a.keyRole ? ['fkOf', 'keyRole'] : ['fkOf'] });
      done.add(a.id); // visited next: what is below it loses its value too
    }
  }
  return ops;
}
