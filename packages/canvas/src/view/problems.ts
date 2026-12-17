// Pure mapping of diagnostics onto canvas elements, for node/edge badges and the Problems drawer. Reads only.
import type { Diagnostic } from '@stc/core';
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
  /** What a click selects, opening the properties popover at that object, attribute or relationship. */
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
