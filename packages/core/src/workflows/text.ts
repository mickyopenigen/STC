import { validateModelOps, validateRegistryOps, type SchemaError } from '@stc/schema';
import { applyOps, load, schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { serialize } from '../json/serialize.js';
import { modelKind } from '../model/kind.js';
import { hasLinkContent, physicalize, unchecked } from '../physicalize/engine.js';
import { registryKind } from '../registry/kind.js';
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
