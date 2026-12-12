import { checkCanonical, load } from '../doc/engine.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { modelKind } from '../model/kind.js';
import { registryKind } from '../registry/kind.js';
import { CODES, type Diagnostic, type Gate } from './codes.js';

/** load (parse, formatVersion, schema) -> rules for `gate` -> FMT_NOT_CANONICAL where the gate includes it. */
export function validateText(kind: 'model' | 'registry', text: string, ctx: OpContext & { gate: Gate }): Diagnostic[] {
  return kind === 'model' ? run(modelKind, text, ctx) : run(registryKind, text, ctx);
}

function run<D>(kind: DocumentKind<D, never>, text: string, ctx: OpContext & { gate: Gate }): Diagnostic[] {
  const r = load(text, kind);
  if (!r.ok) return r.errors;
  return [
    ...kind.rules.filter((rule) => rule.gates.includes(ctx.gate)).flatMap((rule) => rule.check(r.doc, ctx)),
    ...((CODES.FMT_NOT_CANONICAL.gates as readonly Gate[]).includes(ctx.gate) ? checkCanonical(text, r.doc, kind) : []),
  ];
}
