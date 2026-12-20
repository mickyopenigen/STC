import type { SchemaError } from '@stc/schema';
import { parseJson } from '../json/parse.js';
import { serialize } from '../json/serialize.js';
import { CODES, diag, fromPointer, type Diagnostic } from '../validate/codes.js';
import type { DocumentKind, OpContext, OpDef } from './kind.js';

export type LoadResult<D> = { ok: true; doc: D } | { ok: false; errors: Diagnostic[] };
export type ApplyResult<D, O> = { ok: true; doc: D; applied: O[]; inverse: O[] } | { ok: false; errors: Diagnostic[] };

const VERSION = /^(\d+)\.\d+$/;

/** text -> strict parse -> formatVersion gate -> upgrade -> schema. The doc is returned as parsed (not normalized). */
export function load<D>(text: string, kind: DocumentKind<D, never>): LoadResult<D> {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  const fv = isRecord(v) ? v.formatVersion : undefined;
  const major = typeof fv === 'string' ? VERSION.exec(fv)?.[1] : undefined;
  if (major !== undefined && !kind.formatVersions.includes(major)) {
    const supported = kind.formatVersions.map((m) => `${m}.x`).join(', ');
    return {
      ok: false,
      errors: [diag('FORMAT_VERSION_UNSUPPORTED', '/formatVersion', null, `formatVersion ${fv} is not supported (reads ${supported}).`, `Open this file with an stc release that reads formatVersion ${fv}.`)],
    };
  }
  const up = kind.upgrade ? kind.upgrade(v) : { ok: true as const, value: v };
  if (!up.ok) return up;
  const errors = kind.validateSchema(up.value);
  return errors.length ? { ok: false, errors } : { ok: true, doc: up.value as D };
}

/** FMT_NOT_CANONICAL when `text` differs from the canonical serialization of its loaded `doc` (D57). */
export function checkCanonical<D>(text: string, doc: D, kind: DocumentKind<D, never>): Diagnostic[] {
  const canonical = serialize(doc, kind);
  if (canonical === text) return [];
  const a = text.split('\n');
  const b = canonical.split('\n');
  let line = 0;
  while (a[line] === b[line]) line++;
  return [diag('FMT_NOT_CANONICAL', '', null, `Not in canonical form from line ${line + 1}.`, CODES.FMT_NOT_CANONICAL.fix)];
}

/**
 * All-or-nothing: per op resolve -> validate (errors carry opIndex) -> inverse -> apply -> normalize;
 * then schema and `apply`-gated rules on the final state. `doc` is never mutated.
 */
export function applyOps<D, O extends { op: string }>(
  doc: D,
  ops: readonly O[],
  kind: DocumentKind<D, O>,
  ctx: OpContext = {},
): ApplyResult<D, O> {
  let cur = doc;
  const applied: O[] = [];
  const inverses: O[][] = [];
  for (const [opIndex, raw] of ops.entries()) {
    const def = Object.hasOwn(kind.ops, raw.op) ? (kind.ops as Readonly<Record<string, OpDef<D, O>>>)[raw.op] : undefined;
    if (!def) {
      return { ok: false, errors: [{ ...diag('OP_UNKNOWN', '', null, `No op "${raw.op}" for ${kind.kind} documents.`, `Use a ${kind.kind} op from \`stc schema ops\`; "${raw.op}" is not one.`), opIndex }] };
    }
    const op = def.resolve ? def.resolve(cur, raw, ctx) : raw;
    const errors = def.validate(cur, op, ctx).filter((d) => d.severity === 'error');
    if (errors.length) return { ok: false, errors: errors.map((d) => ({ ...d, opIndex })) };
    inverses.push(def.inverse(cur, op, ctx));
    cur = kind.normalize(def.apply(cur, op, ctx));
    applied.push(op);
  }
  const errors = [
    ...kind.validateSchema(cur),
    ...kind.rules.filter((r) => r.gates.includes('apply')).flatMap((r) => r.check(cur, ctx)),
  ].filter((d) => d.severity === 'error');
  if (errors.length) return { ok: false, errors: errors.map((d) => withLastToucher(d, applied)) };
  return { ok: true, doc: cur, applied, inverse: inverses.reverse().flat() };
}

/** A final-state error gets the index of the last op naming its objectId anywhere in its fields, if any. */
function withLastToucher(d: Diagnostic, applied: readonly unknown[]): Diagnostic {
  if (d.objectId === null) return d;
  const needle = JSON.stringify(d.objectId);
  for (let i = applied.length - 1; i >= 0; i--) if (JSON.stringify(applied[i]).includes(needle)) return { ...d, opIndex: i };
  return d;
}

// Every ID, ref and slug pattern in the schemas ends with this; Ajv reports only relative schemaPaths.
const ID_PATTERN_TAIL = '[a-z0-9]+(_[a-z0-9]+)*$';

/**
 * Wraps an Ajv standalone validator: one diagnostic per error, objectId = nearest enclosing `id`.
 * Schema errors with their own catalogue code (ID_FORMAT, LAYER_PHYSICAL_IN_OBJECTS) get it instead of SCHEMA_INVALID.
 */
export function schemaDiagnostics(validate: { (v: unknown): boolean; errors?: SchemaError[] | null }, value: unknown): Diagnostic[] {
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => {
    const path = e.instancePath;
    const { id, node } = walk(value, path);
    if (e.keyword === 'pattern' && String(e.params.pattern).endsWith(ID_PATTERN_TAIL)) {
      return diag('ID_FORMAT', path, id, `${JSON.stringify(node)} is not a valid ID or reference (${String(e.params.pattern)}).`, `Use a lowercase <prefix>_<slug> ID here, e.g. obj_customer, or <modelId>:<id> for another model.`);
    }
    if (e.keyword === 'enum' && node === 'physical' && /^\/objects\/\d+\/layers\/\d+$/.test(path)) {
      return diag('LAYER_PHYSICAL_IN_OBJECTS', path, id, 'Objects cannot carry the physical layer; physical tables are generated (D46).', 'Remove "physical" from these layers; stc physicalize generates the table.');
    }
    const extra = e.keyword === 'additionalProperties' ? ` (${String(e.params.additionalProperty)})` : '';
    return diag('SCHEMA_INVALID', path, id, `${e.message ?? e.keyword}${extra}`, schemaHint(e, path));
  });
}

/** The specific remedy for the common Ajv keywords; others fall back to the code's generic fix. */
function schemaHint(e: SchemaError, path: string): string | undefined {
  const at = path || 'the root';
  switch (e.keyword) {
    case 'required':
      return `Add the required field ${String(e.params.missingProperty)} at ${at}.`;
    case 'additionalProperties':
      return `Remove the unknown field ${String(e.params.additionalProperty)} from ${at}.`;
    case 'enum':
      return `Use one of: ${(e.params.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')}.`;
    case 'type':
      return `Use a value of type ${String(e.params.type)} at ${at}.`;
    case 'const':
      return `Set ${at} to ${JSON.stringify(e.params.allowedValue)}.`;
    default:
      return undefined;
  }
}

/** The node at `pointer` and the nearest enclosing `id` (the node's own id counts). */
function walk(root: unknown, pointer: string): { id: string | null; node: unknown } {
  const idOf = (n: unknown): string | null => (isRecord(n) && typeof n.id === 'string' ? n.id : null);
  let node = root;
  let id = idOf(root);
  for (const seg of fromPointer(pointer)) {
    node = typeof node === 'object' && node !== null && Object.hasOwn(node, seg) ? (node as Record<string, unknown>)[seg] : undefined;
    id = idOf(node) ?? id;
  }
  return { id, node };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
