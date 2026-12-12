import { validateModelOps, validateRegistryOps, type SchemaError } from '@stc/schema';
import { applyOps, load, schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { serialize } from '../json/serialize.js';
import { modelKind } from '../model/kind.js';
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
