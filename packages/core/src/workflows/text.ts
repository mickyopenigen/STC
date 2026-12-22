import { validateModelOps, validateRegistryOps, type ModelDoc, type SchemaError } from '@stc/schema';
import { applyOps, load, schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { serialize } from '../json/serialize.js';
import { modelKind } from '../model/kind.js';
import { mergeDocs, type MergeConflict, type MergeOptions } from '../diff/merge.js';
import { ontologyBaseKind } from '../ontology/kind.js';
import { checkPhysical, hasLinkContent, physicalize, unchecked } from '../physicalize/engine.js';
import { registryKind } from '../registry/kind.js';
import { createRegistryView, type RegistryView } from '../registry/view.js';
import { fromPointer, type Diagnostic } from '../validate/codes.js';

export type ApplyTextResult =
  | { ok: true; text: string; applied: unknown[]; inverse: unknown[]; changed: boolean }
  | { ok: false; errors: Diagnostic[] };

/**
 * load -> schema-check the op batch -> applyOps -> serialize. Shared by the CLI and the extension.
 * Op-batch schema errors carry a path into the batch (e.g. '/3/name') and that op's opIndex.
 */
export function applyText(kind: 'model' | 'registry', text: string, ops: unknown, ctx: OpContext = {}): ApplyTextResult {
  return kind === 'model' ? run(modelKind, validateModelOps, text, ops, ctx) : run(registryKind, validateRegistryOps, text, ops, ctx);
}

function run<D, O extends { op: string }>(
  kind: DocumentKind<D, O>,
  validateOps: { (v: unknown): boolean; errors?: SchemaError[] | null },
  text: string,
  ops: unknown,
  ctx: OpContext,
): ApplyTextResult {
  const opErrors = schemaDiagnostics(validateOps, ops).map((d) => {
    const i = Number(fromPointer(d.path)[0]);
    return Number.isInteger(i) ? { ...d, opIndex: i } : d;
  });
  if (opErrors.length) return { ok: false, errors: opErrors };
  const loaded = load(text, kind);
  if (!loaded.ok) return loaded;
  const r = applyOps(loaded.doc, ops as O[], kind, ctx);
  if (!r.ok) return r;
  const out = serialize(r.doc, kind);
  return { ok: true, text: out, applied: r.applied, inverse: r.inverse, changed: out !== text };
}

export type PhysicalizeTextResult = { ok: true; text: string; changed: boolean } | { ok: false; errors: Diagnostic[] };

/**
 * load -> structural rules -> physicalize (with ctx.registry for owned links, D44) -> replace `physical` -> serialize.
 * Refuses on any error, and without a registry when the stored physical section has link-derived tables.
 */
export function physicalizeText(text: string, ctx: OpContext = {}): PhysicalizeTextResult {
  const loaded = load(text, modelKind);
  if (!loaded.ok) return loaded;
  const doc = loaded.doc;
  const isError = (d: Diagnostic): boolean => d.severity === 'error';
  const structural = modelKind.rules.filter((r) => r.gates.includes('apply')).flatMap((r) => r.check(doc, ctx)).filter(isError);
  if (structural.length) return { ok: false, errors: structural };
  if (!ctx.registry && hasLinkContent(doc)) return { ok: false, errors: [unchecked()] };
  const r = physicalize(doc, ctx.registry);
  const errors = r.diagnostics.filter(isError);
  if (errors.length) return { ok: false, errors };
  const out = serialize({ ...doc, physical: r.physical }, modelKind);
  return { ok: true, text: out, changed: out !== text };
}

/** updateSettings only sets the DDL defaults (D74), which name and constrain tables at compile time. */
const LAYOUT_OPS = new Set(['setLayout', 'addDiagram', 'updateDiagram', 'removeDiagram', 'updateSettings']);
/** An updateObject that only sets or clears tags: tags pick diagram membership (D66) and never reach the physical layer. */
const tagsOnly = (o: { op: string; set?: object; unset?: string[] }): boolean =>
  o.op === 'updateObject' && Object.keys(o.set ?? {}).every((k) => k === 'tags') && (o.unset ?? []).every((k) => k === 'tags');
/** True when every op touches only diagrams, object tags or DDL settings, so the batch cannot change the physical layer. */
export const layoutOnly = (ops: readonly { op: string }[]): boolean => ops.every((o) => LAYOUT_OPS.has(o.op) || tagsOnly(o));

export type ApplyModelTextResult =
  | { ok: true; text: string; applied: unknown[]; inverse: unknown[]; changed: boolean; physicalized: boolean; warnings: Diagnostic[] }
  | { ok: false; errors: Diagnostic[] };

/**
 * applyText on a model, then re-physicalize in the same edit (D63 canvas, D73 CLI) unless the batch is layout-only
 * and not `force`d. `physicalized` says whether the physical section was regenerated. A refusal keeps the logical
 * edit and the previous physical section, and comes back as `warnings` (ARCHITECTURE Decision 4); with `force`
 * 'required' it refuses the whole batch instead (D76: following a logical name must not leave a clash behind).
 */
export function applyModelText(text: string, ops: unknown, ctx: OpContext = {}, force: boolean | 'required' = false): ApplyModelTextResult {
  const r = applyText('model', text, ops, ctx);
  if (!r.ok) return r;
  const done = (out: string, physicalized: boolean, warnings: Diagnostic[]): ApplyModelTextResult => ({ ...r, text: out, changed: out !== text, physicalized, warnings });
  if (!force && layoutOnly(ops as { op: string }[])) return done(r.text, false, []);
  const p = physicalizeText(r.text, ctx);
  if (!p.ok && force === 'required') return p;
  return p.ok ? done(p.text, true, []) : done(r.text, false, p.errors.map((d) => ({ ...d, severity: 'warning' as const })));
}

export type MergeTextResult =
  | { ok: true; text: string; conflicts: MergeConflict[]; stale: string[] }
  | { ok: false; errors: Diagnostic[] };

/**
 * 3-way merge of model or ontology text (ARCHITECTURE flow F); `base` '' means no common ancestor. A model's
 * physical section is not merged but regenerated from the merged logical layer (ctx.registry for owned links),
 * and `stale` lists the other registered models whose physical layer the merge leaves stale (D44). Conflicts
 * resolve to ours, so `text` is valid; a merge result that breaks a rule (e.g. theirs added a relationship to an
 * object ours removed) is { ok: false }.
 */
export function mergeText(
  kind: 'model' | 'ontology',
  base: string,
  ours: string,
  theirs: string,
  opts: MergeOptions & OpContext = {},
): MergeTextResult {
  const docKind = (kind === 'model' ? modelKind : ontologyBaseKind) as DocumentKind<unknown, never>;
  const [b, o, t] = [base, ours, theirs].map((text, i) => (i === 0 && text.trim() === '' ? undefined : load(text, docKind)));
  if (!o?.ok || !t?.ok || (b && !b.ok)) return { ok: false, errors: [b, o, t].flatMap((r) => (r && !r.ok ? r.errors : [])) };
  if (kind === 'ontology') {
    const m = mergeDocs(docKind, b?.doc, o.doc, t.doc, opts);
    const text = serialize(m.doc, docKind);
    const valid = load(text, docKind);
    return valid.ok ? { ok: true, text, conflicts: m.conflicts, stale: [] } : valid;
  }
  const strip = (d: unknown): ModelDoc => ({ ...(d as ModelDoc), physical: [] });
  const m = mergeDocs(modelKind, b && strip(b.doc), strip(o.doc), strip(t.doc), opts);
  // Ours' physical goes back in only so physicalizeText still refuses link tables without a registry.
  const r = physicalizeText(serialize({ ...m.doc, physical: (o.doc as ModelDoc).physical }, modelKind), opts);
  if (!r.ok) return r;
  const merged = (load(r.text, modelKind) as { doc: ModelDoc }).doc;
  return { ok: true, text: r.text, conflicts: m.conflicts, stale: opts.registry ? staleAfter(merged, opts.registry) : [] };
}

/** Other registered models with PHYSICAL_DRIFT once `merged` replaces its registered copy. */
function staleAfter(merged: ModelDoc, registry: RegistryView): string[] {
  const models = new Map<string, ModelDoc>();
  for (const id of registry.modelIds()) {
    const doc = id === merged.model.id ? merged : registry.model(id);
    if (doc) models.set(id, doc);
  }
  const view = createRegistryView(registry.doc, models);
  return [...models]
    .filter(([id, doc]) => id !== merged.model.id && checkPhysical(doc, { registry: view }, modelKind).some((d) => d.code === 'PHYSICAL_DRIFT'))
    .map(([id]) => id);
}
