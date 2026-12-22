// Pure mapping of diagnostics onto canvas elements, for node/edge badges and the Problems drawer. Reads only.
import type { Diagnostic } from '@stc/core';
import { rootOf } from '@stc/core/query';
import type { ModelDoc } from '@stc/schema';
import type { Selection } from '../components/context.js';

export interface ProblemCounts {
  errors: number;
  warnings: number;
}

/** Where a diagnostic lands on the canvas. */
export interface ProblemTarget {
  /** Node or edge id that carries its badge (object, relationship or physical table); null for model-level ones. */
  element: string | null;
  /** Drawer group: the owning object, relationship or table, or 'Model'. */
  group: string;
  /** What a click selects, opening the properties panel at that object, attribute or relationship. */
  selection: Selection;
}

const PATH = /^\/(objects|relationships|physical)\/(\d+)(?:\/attributes\/(\d+))?/;

export function problemTarget(doc: ModelDoc, d: Diagnostic): ProblemTarget {
  const m = PATH.exec(d.path);
  if (m?.[1] === 'objects') {
    const o = doc.objects[Number(m[2])];
    const a = m[3] === undefined ? undefined : o?.attributes[Number(m[3])];
    if (o) return { element: o.id, group: o.name, selection: a ? { kind: 'attribute', id: a.id } : { kind: 'object', id: o.id } };
  }
  if (m?.[1] === 'relationships') {
    const r = doc.relationships[Number(m[2])];
    if (r) return { element: r.id, group: r.name, selection: { kind: 'relationship', id: r.id } };
  }
  if (m?.[1] === 'physical') {
    const t = doc.physical[Number(m[2])];
    if (t) return { element: t.id, group: t.name, selection: null };
  }
  // Rules that point outside an element (e.g. settings) may still name the object they concern.
  const o = doc.objects.find((x) => x.id === d.objectId);
  if (o) return { element: o.id, group: o.name, selection: { kind: 'object', id: o.id } };
  return { element: null, group: 'Model', selection: null };
}

/**
 * Core's subtype diagnostics in the canvas's plain words (#152): "kind" for subtype, the "Store kinds as" names for
 * the subtype.* patterns, names for ids. The codes are unchanged; anything else returns undefined (use core's message).
 */
export function plainText(doc: ModelDoc, d: Diagnostic): string | undefined {
  const o = doc.objects.find((x) => x.id === d.objectId);
  if (!o) return undefined;
  if (d.code === 'TAG_UNDECLARED') {
    const tag = o.tags?.[Number(d.path.split('/').pop())] ?? '';
    return `${o.name}: the tag "${tag}" is not in this model's list of tags. Check its spelling, or add it to the list in the model's settings.`;
  }
  if (d.code === 'SUPERTYPE_INVALID') return `${o.name}: "Is a kind of" must name an existing object, and kinds cannot loop back to themselves. Pick another object, or Nothing (standalone).`;
  const supOf = doc.objects.find((x) => x.id === o.supertype);
  // D70: the root of the kind tree decides how every level is stored.
  const root = rootOf(o, doc.objects);
  // A kind, at any level, with its own pattern: only the root may choose how kinds are stored (#164, D70).
  if (d.code === 'PHYS_PARAM_INVALID' && d.path.endsWith('/physicalization/pattern') && root !== o && supOf && o.physicalization?.pattern !== '1:1') {
    const decides = root === supOf ? `${root.name}'s settings decide how it is stored` : `${root.name} decides how every kind below it is stored`;
    return root.physicalization?.pattern.startsWith('subtype.')
      ? `${o.name} is a kind of ${supOf.name}, so ${decides}; it cannot have its own pattern. Reset it to stored with ${root.name}.`
      : `${o.name} is a kind of ${supOf.name}, so ${decides}; it cannot have its own pattern. Reset it, and choose how kinds are stored on ${root.name}.`;
  }
  // The one PHYS_PARAM_INVALID at the object itself while it keeps history under split: no business key to link kinds by (D68).
  if (d.code === 'PHYS_PARAM_INVALID' && d.path === `/objects/${doc.objects.indexOf(o)}` && o.physicalization?.pattern === 'subtype.split' && o.physicalization.history === 'scd2')
    return `${o.name} keeps history, so each of its kinds links to it by its key, and it has none. Set Key to Primary on an attribute, or set History to None.`;
  if (d.code !== 'PHYS_PARAM_IGNORED') return undefined;
  if (d.path.endsWith('/physicalization/pattern')) return `${o.name} has no kinds, so its "Store kinds as" setting is ignored and it is stored in its own table. Reset it, or make another object a kind of ${o.name}.`;
  if (d.path.endsWith('/params/discriminatorColumn')) return `${o.name}: Kind column name only applies when kinds are stored as one table for all kinds, so it is ignored. Clear it.`;
  if (root === o) return undefined;
  const sup = root.name;
  const rolled = `${o.name} is stored in ${sup}'s table (one table for all kinds)`;
  if (d.path.endsWith('/physicalization/history')) return `${rolled}, so ${sup}'s history setting decides for it. Turn history off on ${o.name}.`;
  if (d.path.endsWith('/physicalization/params')) return `${rolled}, so only its column names can be changed. Clear its other settings.`;
  if (d.path.endsWith('/params/surrogateKey')) return `${o.name} shares ${sup}'s key, so it cannot have its own surrogate key. Clear it.`;
  return undefined;
}

/** Error and warning counts per node/edge id. */
export function problemCounts(doc: ModelDoc, diags: readonly Diagnostic[]): Map<string, ProblemCounts> {
  const out = new Map<string, ProblemCounts>();
  for (const d of diags) {
    const id = problemTarget(doc, d).element;
    if (!id || d.severity === 'info') continue;
    const c = out.get(id) ?? { errors: 0, warnings: 0 };
    c[d.severity === 'error' ? 'errors' : 'warnings']++;
    out.set(id, c);
  }
  return out;
}
