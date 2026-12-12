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
  FMT_NOT_CANONICAL: {
    severity: 'warning',
    gates: ['validate'],
    description: 'The file is valid but not in canonical form; re-serializing would change it (D57).',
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
