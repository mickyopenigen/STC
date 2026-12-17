import type { CollectionSpec, DocumentKind } from '../doc/kind.js';
import { diag, toPointer, type Diagnostic } from '../validate/codes.js';

/** A MERGE_CONFLICT diagnostic plus the three values (absent = the field or item is absent on that side). */
export interface MergeConflict extends Diagnostic {
  base?: unknown;
  ours?: unknown;
  theirs?: unknown;
}

export interface MergeOptions {
  /** Which side wins a layout (diagrams) conflict; layout conflicts are never reported. Default ours. */
  layout?: 'ours' | 'theirs';
}

export interface MergeResult<D> {
  /** Every conflict resolved to ours (layout per `opts.layout`), normalized. */
  doc: D;
  conflicts: MergeConflict[];
}

type Json = Record<string, unknown>;
const LAYOUT_SECTION = 'diagrams';

/**
 * Field-level 3-way merge by ID, driven by the descriptor's collections. A change on one side wins; the same
 * change on both sides is taken once; different changes to the same field, delete-vs-modify and different
 * reorders of an author-ordered collection are conflicts. Arrays outside collections are compared whole.
 * `base` undefined (no common ancestor) makes every difference a conflict. Conflict paths point into ours
 * (into theirs for items only theirs has).
 */
export function mergeDocs<D>(kind: DocumentKind<D, never>, base: D | undefined, ours: D, theirs: D, opts: MergeOptions = {}): MergeResult<D> {
  const conflicts: MergeConflict[] = [];
  const conflict = (at: Path, b: unknown, o: unknown, t: unknown, message: string): unknown => {
    if (at.real[0] === LAYOUT_SECTION) return opts.layout === 'theirs' ? t : o;
    const c: MergeConflict = diag('MERGE_CONFLICT', toPointer(at.real), at.objectId, message, 'Ours was kept; if theirs should win, apply it with an op.');
    if (b !== undefined) c.base = b;
    if (o !== undefined) c.ours = o;
    if (t !== undefined) c.theirs = t;
    conflicts.push(c);
    return o;
  };

  const merge = (b: unknown, o: unknown, t: unknown, at: Path): unknown => {
    if (same(o, t)) return o;
    if (same(b, o)) return t;
    if (same(b, t)) return o;
    if (isRecord(o) && isRecord(t) && (b === undefined || isRecord(b))) {
      const out: [string, unknown][] = [];
      for (const k of unionKeys(b, o, t)) {
        const v = merge(own(b, k), own(o, k), own(t, k), at.key(k));
        if (v !== undefined) out.push([k, v]);
      }
      return Object.fromEntries(out); // defines own keys, so even "__proto__" stays data
    }
    const spec = kind.collections.find((c) => c.pointer === toPointer(at.spec));
    if (spec && Array.isArray(o) && Array.isArray(t) && (b === undefined || Array.isArray(b))) {
      return mergeCollection(spec, b ?? [], o, t, at);
    }
    const what = b === undefined ? 'both sides added it with different values' : o === undefined ? 'ours removed it; theirs changed it' : t === undefined ? 'theirs removed it; ours changed it' : 'both sides changed it differently';
    return conflict(at, b, o, t, what);
  };

  const mergeCollection = (spec: CollectionSpec, b: unknown[], o: unknown[], t: unknown[], at: Path): unknown[] => {
    const keyOf = (x: unknown): string => String(isRecord(x) ? x[spec.idKey] : x);
    const [mb, mo, mt] = [b, o, t].map((xs) => new Map(xs.map((x, i) => [keyOf(x), { x, i }])));
    const merged = new Map<string, unknown>();
    for (const k of [...new Set([...mo!.keys(), ...mt!.keys()])].sort()) {
      const inOurs = mo!.get(k);
      const item = at.item(inOurs ? inOurs.i : mt!.get(k)!.i, (inOurs ?? mt!.get(k)!).x);
      const v = merge(mb!.get(k)?.x, inOurs?.x, mt!.get(k)?.x, item);
      if (v !== undefined) merged.set(k, v);
    }
    // Author order (and the order of the returned list): one side's order as the skeleton, the other's additions slotted in before their successor (appends stay appends).
    const [ko, kt, kb] = [o, t, b].map((xs) => xs.map(keyOf));
    const both = (ks: string[]): string[] => ks.filter((k) => mo!.has(k) && mt!.has(k) && merged.has(k));
    let skeleton = ko!;
    let other = kt!;
    if (!same(both(ko!), both(kt!))) {
      if (same(both(kb!), both(ko!))) [skeleton, other] = [kt!, ko!];
      else if (!same(both(kb!), both(kt!))) conflict(at, both(kb!), both(ko!), both(kt!), 'both sides reordered it differently');
    }
    const order = skeleton.filter((k) => merged.has(k));
    let before = order.length;
    for (const k of [...other].reverse()) {
      const i = order.indexOf(k);
      if (i >= 0) before = i;
      else if (merged.has(k)) order.splice(before, 0, k);
    }
    return order.map((k) => merged.get(k));
  };

  const doc = merge(base === undefined ? undefined : kind.normalize(base), kind.normalize(ours), kind.normalize(theirs), root());
  return { doc: kind.normalize(doc as D), conflicts };
}

/** Where the merge is: the real pointer (into ours), the descriptor pointer ('*' for indexes) and the nearest enclosing id. */
interface Path {
  real: string[];
  spec: string[];
  objectId: string | null;
  key(k: string): Path;
  item(i: number, node: unknown): Path;
}

function root(): Path {
  return path([], [], null);
}

function path(real: string[], spec: string[], objectId: string | null): Path {
  return {
    real,
    spec,
    objectId,
    key: (k) => path([...real, k], [...spec, k], objectId),
    item: (i, node) => path([...real, String(i)], [...spec, '*'], isRecord(node) && typeof node.id === 'string' ? node.id : objectId),
  };
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

function unionKeys(...xs: unknown[]): string[] {
  return [...new Set(xs.flatMap((x) => (isRecord(x) ? Object.keys(x) : [])))].sort(); // code-unit order
}

function own(r: Json | undefined, k: string): unknown {
  return r !== undefined && Object.hasOwn(r, k) ? r[k] : undefined;
}

function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
