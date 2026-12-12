import type { DocumentKind } from '../doc/kind.js';
import { fromPointer, toPointer } from '../validate/codes.js';

export type ChangeKind = 'added' | 'removed' | 'changed' | 'moved' | 'reordered';
export type ChangeSection =
  | 'meta' | 'settings' | 'imports' | 'vvls' | 'objects' | 'relationships' | 'physical' | 'layout' // model
  | 'models' | 'links'; // registry
export type ChangeEntity =
  | 'model' | 'object' | 'attribute' | 'relationship' | 'vvl' | 'vvlValue' | 'import' | 'diagram' | 'diagramNode'
  | 'physicalObject' | 'physicalColumn' | 'registryModel' | 'link';

/** `path` is a JSON pointer relative to the entity (document root for meta/settings); absent before/after = field absent. */
export interface FieldChange {
  path: string;
  before?: unknown;
  after?: unknown;
}

/**
 * One semantic change, keyed by ID (VVL values by code, diagram nodes by ref, imports by model).
 * - changed: `fields` holds leaf-level before/after; nested collections are reported as their own changes.
 * - moved: the entity changed parent; `parentId` is the new parent, `fields` is [{ path: 'parentId', before, after }].
 * - reordered: the author order of a child collection changed; `id` is the parent, `fields` is
 *   [{ path: '/<collection>', before, after }] with the IDs present in both versions.
 */
export interface Change {
  kind: ChangeKind;
  section: ChangeSection;
  entity: ChangeEntity;
  id: string;
  parentId?: string;
  fields?: FieldChange[];
}

const ENTITY: Readonly<Record<string, ChangeEntity>> = {
  '/imports': 'import',
  '/vvls': 'vvl',
  '/vvls/*/values': 'vvlValue',
  '/objects': 'object',
  '/objects/*/attributes': 'attribute',
  '/relationships': 'relationship',
  '/physical': 'physicalObject',
  '/physical/*/columns': 'physicalColumn',
  '/diagrams': 'diagram',
  '/diagrams/*/nodes': 'diagramNode',
  '/models': 'registryModel',
  '/links': 'link',
};
const SECTION: Readonly<Record<string, ChangeSection>> = { $schema: 'meta', formatVersion: 'meta', model: 'meta', diagrams: 'layout' };
const KIND_ORDER: readonly ChangeKind[] = ['removed', 'added', 'moved', 'changed', 'reordered'];

type Json = Record<string, unknown>;
interface Entry {
  key: string;
  id: string;
  parentId: string | undefined;
  item: Json;
}

/**
 * Semantic diff of two documents of the same kind, driven by the descriptor's collections. Both sides are
 * normalized first, so non-canonical ordering and sub-grid layout jitter are not changes. Layout (diagrams)
 * is excluded unless `includeLayout`. Output is sorted: section, collection, parentId, id, change kind.
 */
export function diff<D>(a: D, b: D, kind: DocumentKind<D, never>, opts: { includeLayout?: boolean } = {}): Change[] {
  const da = kind.normalize(a) as Json;
  const db = kind.normalize(b) as Json;
  const keep = (s: ChangeSection): boolean => opts.includeLayout === true || s !== 'layout';
  const sectionRank = new Map<ChangeSection, number>();
  for (const key of kind.sectionOrder) if (!sectionRank.has(sectionOf(key))) sectionRank.set(sectionOf(key), sectionRank.size);
  const out: { rank: [number, number]; change: Change }[] = [];
  const push = (collection: number, change: Change): void => {
    out.push({ rank: [sectionRank.get(change.section) ?? sectionRank.size, collection], change });
  };

  // Top-level keys outside any collection (meta, settings): one `changed` per section.
  const roots = new Set(kind.collections.map((c) => fromPointer(c.pointer)[0]));
  const bySection = new Map<ChangeSection, FieldChange[]>();
  for (const key of unionKeys(da, db)) {
    if (roots.has(key) || !keep(sectionOf(key))) continue;
    const fields = bySection.get(sectionOf(key)) ?? [];
    fieldDiff(da[key], db[key], toPointer([key]), fields);
    bySection.set(sectionOf(key), fields);
  }
  const model = db.model;
  const docId = isRecord(model) && typeof model.id === 'string' ? model.id : '';
  for (const [section, fields] of bySection) if (fields.length) push(-1, { kind: 'changed', section, entity: 'model', id: docId, fields });

  kind.collections.forEach((spec, rank) => {
    const segs = fromPointer(spec.pointer);
    const section = sectionOf(segs[0] ?? '');
    if (!keep(section)) return;
    const entity = ENTITY[spec.pointer];
    if (!entity) throw new Error(`diff: no entity name for collection ${spec.pointer}`);
    const base = { section, entity };
    const childKeys = new Set(
      kind.collections
        .filter((c) => c.pointer.startsWith(spec.pointer + '/*/') && !c.pointer.slice(spec.pointer.length + 3).includes('/'))
        .map((c) => c.pointer.slice(spec.pointer.length + 3)),
    );
    const ea = entries(da, segs, spec.idKey, kind);
    const eb = entries(db, segs, spec.idKey, kind);
    const ma = new Map(ea.map((e) => [e.key, e]));
    const mb = new Map(eb.map((e) => [e.key, e]));
    const at = (e: Entry): { id: string; parentId?: string } => (e.parentId === undefined ? { id: e.id } : { id: e.id, parentId: e.parentId });

    for (const e of ea) if (!mb.has(e.key)) push(rank, { kind: 'removed', ...base, ...at(e) });
    for (const e of eb) {
      const old = ma.get(e.key);
      if (!old) {
        push(rank, { kind: 'added', ...base, ...at(e) });
        continue;
      }
      if (old.parentId !== e.parentId) {
        push(rank, { kind: 'moved', ...base, ...at(e), fields: [{ path: 'parentId', before: old.parentId, after: e.parentId }] });
      }
      const fields: FieldChange[] = [];
      for (const k of unionKeys(old.item, e.item)) if (!childKeys.has(k)) fieldDiff(old.item[k], e.item[k], toPointer([k]), fields);
      if (fields.length) push(rank, { kind: 'changed', ...base, ...at(e), fields });
    }

    if (spec.order !== 'preserve') return;
    // Author order of the items that kept their parent; adds, removes and moves are reported above.
    const parentSpec = kind.collections.find((c) => c.pointer === toPointer(segs.slice(0, -2)));
    const orderA = commonOrder(ea, mb);
    for (const [parentId, after] of commonOrder(eb, ma)) {
      const before = orderA.get(parentId) ?? [];
      if (same(before, after)) continue;
      const parentEntity = parentSpec ? ENTITY[parentSpec.pointer] : undefined;
      push(rank, {
        kind: 'reordered',
        section,
        entity: parentEntity ?? 'model',
        id: parentId ?? docId,
        fields: [{ path: toPointer(segs.slice(-1)), before, after }],
      });
    }
  });

  return out
    .sort((x, y) => cmp(x.rank[0], y.rank[0]) || cmp(x.rank[1], y.rank[1]) || cmpChange(x.change, y.change))
    .map((x) => x.change);
}

function sectionOf(key: string): ChangeSection {
  return SECTION[key] ?? (key as ChangeSection);
}

/** Items of the collection at `segs`, with the ID of their immediate parent item. */
function entries<D>(doc: Json, segs: readonly string[], idKey: string, kind: DocumentKind<D, never>): Entry[] {
  // IDs (`<prefix>_<slug>`) are unique document-wide, so they can move between parents; codes and refs are
  // unique only within their parent, so they are keyed by parent too.
  const scoped = idKey !== 'id';
  const out: Entry[] = [];
  const walk = (node: unknown, i: number, parentId: string | undefined): void => {
    if (i === segs.length) {
      if (!Array.isArray(node)) return;
      for (const item of node) {
        if (!isRecord(item)) continue;
        const id = String(item[idKey]);
        out.push({ key: scoped ? `${parentId ?? ''}\u0000${id}` : id, id, parentId, item });
      }
    } else if (segs[i] === '*') {
      const parentKey = kind.collections.find((c) => c.pointer === toPointer(segs.slice(0, i)))?.idKey ?? 'id';
      if (Array.isArray(node)) for (const el of node) if (isRecord(el)) walk(el, i + 1, String(el[parentKey]));
    } else if (isRecord(node)) {
      walk(node[segs[i] ?? ''], i + 1, parentId);
    }
  };
  walk(doc, 0, undefined);
  return out;
}

/** Per parent, the IDs (in order) of the items that sit under the same parent in `other`. */
function commonOrder(xs: readonly Entry[], other: ReadonlyMap<string, Entry>): Map<string | undefined, string[]> {
  const m = new Map<string | undefined, string[]>();
  for (const e of xs) {
    if (other.get(e.key)?.parentId !== e.parentId) continue;
    const list = m.get(e.parentId) ?? [];
    list.push(e.id);
    m.set(e.parentId, list);
  }
  return m;
}

/** Recurses into objects; arrays and scalars are compared whole. */
function fieldDiff(a: unknown, b: unknown, path: string, out: FieldChange[]): void {
  if (isRecord(a) && isRecord(b)) {
    for (const k of unionKeys(a, b)) fieldDiff(a[k], b[k], path + toPointer([k]), out);
    return;
  }
  if (same(a, b)) return;
  const f: FieldChange = { path };
  if (a !== undefined) f.before = a;
  if (b !== undefined) f.after = b;
  out.push(f);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

function unionKeys(a: unknown, b: unknown): string[] {
  const keys = new Set([...(isRecord(a) ? Object.keys(a) : []), ...(isRecord(b) ? Object.keys(b) : [])]);
  return [...keys].sort(); // default sort compares UTF-16 code units
}

function cmp(x: number | string, y: number | string): number {
  return x < y ? -1 : x > y ? 1 : 0;
}

function cmpChange(x: Change, y: Change): number {
  return cmp(x.parentId ?? '', y.parentId ?? '') || cmp(x.id, y.id) || cmp(KIND_ORDER.indexOf(x.kind), KIND_ORDER.indexOf(y.kind));
}

function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
