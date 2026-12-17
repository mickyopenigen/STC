import type { Attribute, ModelDoc, ModelObject, ModelOp, Vvl, VvlValue } from '@stc/schema';
import type { OpDef } from '../../doc/kind.js';
import { diag, toPointer, type Diagnostic } from '../../validate/codes.js';

export type OpOf<K extends ModelOp['op']> = Extract<ModelOp, { op: K }>;
export type ModelOpDef<K extends ModelOp['op']> = OpDef<ModelDoc, OpOf<K>, ModelOp>;

export const notFound = (path: string, id: string, what: string): Diagnostic[] => [
  diag('OP_TARGET_NOT_FOUND', path, id, `No ${what} ${id}.`),
];
export const taken = (path: string, id: string): Diagnostic[] => [diag('OP_ID_TAKEN', path, id, `${id} already exists.`)];
export const badIndex = (path: string, id: string, index: number, max: number): Diagnostic[] =>
  Number.isInteger(index) && index >= 0 && index <= max
    ? []
    : [diag('OP_INVALID_INDEX', path, id, `Index ${index} is outside 0..${max}.`)];

export const objectIndex = (doc: ModelDoc, id: string): number => doc.objects.findIndex((o) => o.id === id);
export const relIndex = (doc: ModelDoc, id: string): number => doc.relationships.findIndex((r) => r.id === id);
export const vvlIndex = (doc: ModelDoc, id: string): number => doc.vvls.findIndex((v) => v.id === id);
export const diagramIndex = (doc: ModelDoc, id: string): number => doc.diagrams.findIndex((d) => d.id === id);

/** [vvlIndex, valueIndex] of a VVL value, by code. */
export function valueAt(doc: ModelDoc, vvlId: string, code: string): [number, number] | undefined {
  const vi = vvlIndex(doc, vvlId);
  const ci = vi < 0 ? -1 : doc.vvls[vi]!.values.findIndex((v) => v.code === code);
  return ci < 0 ? undefined : [vi, ci];
}
export function missingValue(doc: ModelDoc, vvlId: string, code: string): Diagnostic[] {
  if (valueAt(doc, vvlId, code)) return [];
  const vi = vvlIndex(doc, vvlId);
  return vi < 0
    ? notFound('/vvls', vvlId, 'VVL')
    : [diag('OP_TARGET_NOT_FOUND', `/vvls/${vi}/values`, vvlId, `No value ${code} in ${vvlId}.`)];
}

/** [objectIndex, attributeIndex] of an attribute anywhere in the model. */
export function attributeAt(doc: ModelDoc, id: string): [number, number] | undefined {
  for (const [oi, o] of doc.objects.entries()) {
    const ai = o.attributes.findIndex((a) => a.id === id);
    if (ai >= 0) return [oi, ai];
  }
  return undefined;
}

export const replaceAt = <T>(xs: readonly T[], i: number, x: T): T[] => xs.map((y, j) => (j === i ? x : y));
export const insertAt = <T>(xs: readonly T[], i: number, x: T): T[] => [...xs.slice(0, i), x, ...xs.slice(i)];
export const removeAt = <T>(xs: readonly T[], i: number): T[] => xs.filter((_, j) => j !== i);

export const withObject = (doc: ModelDoc, oi: number, f: (o: ModelObject) => ModelObject): ModelDoc => ({
  ...doc,
  objects: doc.objects.map((o, i) => (i === oi ? f(o) : o)),
});
export const withAttribute = (doc: ModelDoc, [oi, ai]: [number, number], f: (a: Attribute) => Attribute): ModelDoc =>
  withObject(doc, oi, (o) => ({ ...o, attributes: o.attributes.map((a, i) => (i === ai ? f(a) : a)) }));
export const withVvl = (doc: ModelDoc, vi: number, f: (v: Vvl) => Vvl): ModelDoc => ({
  ...doc,
  vvls: doc.vvls.map((v, i) => (i === vi ? f(v) : v)),
});
export const withValue = (doc: ModelDoc, vi: number, ci: number, f: (v: VvlValue) => VvlValue): ModelDoc =>
  withVvl(doc, vi, (v) => ({ ...v, values: v.values.map((x, i) => (i === ci ? f(x) : x)) }));

export function omit<T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> {
  const r: Partial<T> = { ...o };
  for (const k of keys) delete r[k];
  return r as Omit<T, K>;
}

/** An update op's effect: drop `unset`, then assign `set`. Keys are schema field names, never user data. */
export function patch<T extends object>(e: T, set: object = {}, unset: readonly string[] = []): T {
  const out: Record<string, unknown> = { ...(e as Record<string, unknown>) };
  for (const k of unset) delete out[k];
  return { ...out, ...set } as T;
}

/** The `{ set, unset }` that undoes patch(e, set, unset). Cast by callers to their op's field types. */
export function unpatch(e: object, set: object = {}, unset: readonly string[] = []): { set?: never; unset?: never } {
  const prev = e as Record<string, unknown>;
  const back: Record<string, unknown> = {};
  const gone: string[] = [];
  for (const k of new Set([...Object.keys(set), ...unset])) {
    if (Object.hasOwn(prev, k)) back[k] = prev[k];
    else gone.push(k);
  }
  return { ...(Object.keys(back).length ? { set: back } : {}), ...(gone.length ? { unset: gone } : {}) } as never;
}

/** `s` refers to one of `ids` (local, or qualified with this model's id). */
export function refersTo(doc: ModelDoc, ids: ReadonlySet<string>): (s: string) => boolean {
  const own = `${doc.model.id}:`;
  return (s) => ids.has(s) || (s.startsWith(own) && ids.has(s.slice(own.length)));
}

/**
 * OP_STILL_REFERENCED if any string in the model outside `skip` (the removed entity) and `/physical`
 * (generated, D23) matches. shortcut: free text equal to an id also counts; fine while ids are slugs.
 */
export function stillReferenced(doc: ModelDoc, id: string, matches: (s: string) => boolean, skip: string): Diagnostic[] {
  const refs: string[] = [];
  const walk = (v: unknown, path: string[]): void => {
    const p = toPointer(path);
    if (p === skip || p === '/physical') return;
    if (typeof v === 'string') {
      if (matches(v)) refs.push(p);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, String(i)]));
    else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
  };
  walk(doc, []);
  return refs.length ? [diag('OP_STILL_REFERENCED', refs[0] ?? '', id, `${id} is still referenced at ${refs.join(', ')}.`)] : [];
}

export function addAttributeOp(objectId: string, a: Attribute, index?: number): OpOf<'addAttribute'> {
  const { id, name, logicalType, ...fields } = a;
  return { op: 'addAttribute', objectId, id, ...(index === undefined ? {} : { index }), name, logicalType, fields };
}

// Op fields that name a target; a generated tbl_/col_ id there is a physical edit (D23).
const REF_KEYS = new Set('id objectId toObjectId target attributeId vvlId diagramId vvlRef from to ref realizes businessKey attr partitionBy clusterBy vvls'.split(' '));
const PHYSICAL_ID = /^([a-z0-9_]+:)?(tbl|col)_/;

function physicalRef(v: unknown, key: string): string | undefined {
  if (typeof v === 'string') return REF_KEYS.has(key) && PHYSICAL_ID.test(v) ? v : undefined;
  const entries: [string, unknown][] = Array.isArray(v)
    ? v.map((x) => [key, x]) // array items inherit their field's key
    : typeof v === 'object' && v !== null
      ? Object.entries(v)
      : [];
  for (const [k, x] of entries) {
    const hit = physicalRef(x, k);
    if (hit) return hit;
  }
  return undefined;
}

/** Wraps every op's validate so it rejects physical targets (D23) before its own checks. */
export function guardPhysical<F extends object>(family: F): F {
  const out: Record<string, OpDef<unknown, object>> = {};
  for (const [name, def] of Object.entries(family) as [string, OpDef<unknown, object>][]) {
    out[name] = {
      ...def,
      validate(doc, op, ctx) {
        const id = physicalRef(op, '');
        if (id === undefined) return def.validate(doc, op, ctx);
        return [diag('OP_PHYSICAL_TARGET', '', id, `${name} cannot target ${id}: physical elements are generated (D23).`)];
      },
    };
  }
  return out as F;
}
