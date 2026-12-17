// The single catalogue of diagnostic codes. Later P0 issues add their codes here; each code needs a
// failing fixture under test/fixtures/errors/<CODE>/ (enforced by test/codes.test.ts).

export type Severity = 'error' | 'warning' | 'info';
/** apply: blocks a write after ops; validate: `stc validate`; check: `--check` modes. */
export type Gate = 'apply' | 'validate' | 'check';

export interface CodeInfo {
  readonly severity: Severity;
  readonly gates: readonly Gate[];
  readonly description: string;
}

const ALL: readonly Gate[] = ['apply', 'validate', 'check'];

export const CODES = {
  JSON_PARSE: { severity: 'error', gates: ALL, description: 'The file is not strict JSON (RFC 8259).' },
  JSON_DUPLICATE_KEY: { severity: 'error', gates: ALL, description: 'An object has the same key twice.' },
  FORMAT_VERSION_UNSUPPORTED: {
    severity: 'error',
    gates: ALL,
    description: 'formatVersion has a major version this engine cannot read (D56).',
  },
  SCHEMA_INVALID: { severity: 'error', gates: ALL, description: 'The document does not match its JSON Schema.' },
  ID_FORMAT: { severity: 'error', gates: ALL, description: 'An ID or reference is not <prefix>_<slug> (or <modelId>:<prefix>_<slug>).' },
  ID_DUPLICATE: { severity: 'error', gates: ALL, description: 'The same ID is used twice in one document.' },
  REF_DANGLING: {
    severity: 'error',
    gates: ALL,
    description: 'A local reference (attribute, diagram node, VVL parent code) points at nothing.',
  },
  REF_CROSS_UNRESOLVED: {
    severity: 'error',
    gates: ALL,
    description: 'A <modelId>:<id> reference names a model or ID the registry does not have.',
  },
  REF_CROSS_NOT_IMPORTED: {
    severity: 'error',
    gates: ALL,
    description: 'A cross-model VVL reference is not listed in the model imports.',
  },
  REF_CROSS_UNCHECKED: {
    severity: 'warning',
    gates: ALL,
    description: 'A cross-model reference could not be checked because no registry was given.',
  },
  VVL_UNKNOWN: { severity: 'error', gates: ALL, description: 'A vvlRef names a VVL that does not exist.' },
  VVL_CODE_DUPLICATE: { severity: 'error', gates: ALL, description: 'A VVL lists the same value code twice.' },
  VVL_CODE_UNKNOWN: {
    severity: 'error',
    gates: ALL,
    description: 'An Expr compares a VVL-backed attribute with a code that is not in the VVL.',
  },
  REL_ENDPOINT_MISSING: { severity: 'error', gates: ALL, description: 'A relationship from/to names an object that does not exist.' },
  REALIZES_TARGET_MISSING: { severity: 'error', gates: ALL, description: 'An object realizes an object that does not exist.' },
  REALIZES_LAYER_INVALID: {
    severity: 'warning',
    gates: ALL,
    description: 'realizes usually links a logical object to a conceptual one (D3a); other layer pairs (e.g. canonical -> mart) are allowed. Fix: check the realizes target, or silence it in settings.diagnostics.',
  },
  REALIZES_CYCLE: {
    severity: 'error',
    gates: ALL,
    description: 'An object realizes itself, directly or through a chain of local realizes links. Fix: remove one realizes link in the loop.',
  },
  SUPERTYPE_INVALID: {
    severity: 'error',
    gates: ALL,
    description: 'An object supertype names an object that does not exist, or the supertype chain loops back to the object.',
  },
  LAYER_PHYSICAL_IN_OBJECTS: {
    severity: 'error',
    gates: ALL,
    description: 'objects[].layers contains physical; physical exists only in the generated physical section (D46).',
  },
  REGISTRY_MODEL_MISSING: { severity: 'error', gates: ALL, description: 'A registry link names a model that is not registered.' },
  REGISTRY_LINK_UNRESOLVED: {
    severity: 'error',
    gates: ALL,
    description: 'A registry link endpoint names an object its model does not have.',
  },
  NAMING_VIOLATION: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'A physical name is duplicated, a reserved word or longer than maxLength (settings.namingStandard); reported on the driving logical element (D48). Fix: rename or pin the name.',
  },
  NAMING_STYLE: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'A pinned or configured physical name breaks the settings.namingStandard case; it is used as written (D48). Fix: change the pin to match the case.',
  },
  PHYS_PARAM_INVALID: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'Physicalization params or settings cannot be realized (e.g. M:N without bridge, unmapped type, pin on a non-key).',
  },
  PHYS_PARAM_IGNORED: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'A physicalization param does not apply to the chosen pattern (e.g. tableName without bridge, discriminatorColumn without subtype.rollup), so generation ignores it. Fix: remove the param or change the pattern.',
  },
  SCD2_NO_SURROGATE: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'An scd2 table has no surrogate key (settings.surrogateKey.strategy none), so it is keyed by its business key plus valid-from. Fix: set strategy identity or uuid, or silence it in settings.diagnostics.',
  },
  SCD2_FK_BUSINESS_KEY: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'An FK references an scd2 table by its business key, which repeats across versions, so the FK is not unique on its own. Fix: give the scd2 table a surrogate key, or join on the business key with bi-temporal filters on both tables.',
  },
  PHYSICAL_DRIFT: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'The stored physical section differs from a fresh physicalize run (hand edit or stale; D23, D25).',
  },
  PHYSICAL_ENGINE_VERSION: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'Physical content matches but generatedBy.engineVersion differs; stc physicalize refreshes it (D55).',
  },
  FMT_NOT_CANONICAL: {
    severity: 'warning',
    gates: ['validate'],
    description: 'The file is valid but not in canonical form; re-serializing would change it (D57).',
  },
  MERGE_CONFLICT: {
    severity: 'error',
    gates: ['apply'],
    description: 'A 3-way merge found the same field changed differently, a delete against a modify, or two different reorders; ours was kept.',
  },
  OP_UNKNOWN: { severity: 'error', gates: ['apply'], description: 'The op name is not in this document kind\'s op family.' },
  OP_TARGET_NOT_FOUND: { severity: 'error', gates: ['apply'], description: 'An op names an id, code or model that does not exist.' },
  OP_ID_TAKEN: { severity: 'error', gates: ['apply'], description: 'An add op names an id, code or model that already exists.' },
  OP_STILL_REFERENCED: {
    severity: 'error',
    gates: ['apply'],
    description: 'A remove op targets something still referenced elsewhere; remove the references first (Decision 10).',
  },
  OP_INVALID_INDEX: { severity: 'error', gates: ['apply'], description: 'An op index is outside the target list.' },
  OP_PHYSICAL_TARGET: {
    severity: 'error',
    gates: ['apply'],
    description: 'An op names a generated physical element (tbl_/col_); edit the logical model and re-run physicalize (D23).',
  },
  DDL_DESTRUCTIVE_CHANGE: {
    severity: 'error',
    gates: ['check'],
    description:
      'An alter-mode DDL compile would drop a table or column, change a column type other than by widening, or re-partition a table; refused unless allowDestructive.',
  },
} as const satisfies Record<string, CodeInfo>;

export type ErrorCode = keyof typeof CODES;

export interface Pos {
  line: number;
  character: number;
}

export interface Diagnostic {
  code: ErrorCode;
  severity: Severity;
  /** JSON pointer into the document ('' = root). */
  path: string;
  objectId: string | null;
  message: string;
  /** apply only: index of the op that caused it. */
  opIndex?: number;
  /** Set by I/O shells. */
  file?: string;
  /** P1: from the pointer map. */
  range?: { start: Pos; end: Pos };
}

/** settings.diagnostics levels, honoured for warning-class codes only. */
export type DiagnosticLevels = Readonly<Record<string, 'off' | 'warning' | 'error'>>;

/** Drops or re-levels warning-class diagnostics per settings.diagnostics; error-class codes cannot be changed. Idempotent. */
export function withDiagnosticLevels(levels: DiagnosticLevels | undefined, diags: Diagnostic[]): Diagnostic[] {
  if (!levels) return diags;
  return diags.flatMap((d) => {
    const level = CODES[d.code].severity === 'warning' && Object.hasOwn(levels, d.code) ? levels[d.code] : undefined;
    return level === undefined ? [d] : level === 'off' ? [] : [{ ...d, severity: level }];
  });
}

export function diag(code: ErrorCode, path: string, objectId: string | null, message: string): Diagnostic {
  return { code, severity: CODES[code].severity, path, objectId, message };
}

/** RFC 6901 pointer from raw segments. */
export function toPointer(segments: readonly string[]): string {
  return segments.map((s) => '/' + s.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

export function fromPointer(pointer: string): string[] {
  return pointer === '' ? [] : pointer.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}
