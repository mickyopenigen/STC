import { diag, toPointer, type Diagnostic } from '../validate/codes.js';
import { spanToRange, type Span } from './pos.js';

/** Where one JSON value sits: the value itself, plus its property key when its parent is an object. */
export interface PointerEntry extends Span {
  key?: Span;
}

/** JSON pointer -> source offsets of every value in the document, for diagnostic ranges. */
export type PointerMap = ReadonlyMap<string, PointerEntry>;

export type ParseResult = { ok: true; value: unknown; pointers?: PointerMap } | { ok: false; errors: Diagnostic[] };

const MAX_DEPTH = 512;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const HEX4 = /^[0-9a-fA-F]{4}$/;
const ESCAPES: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const LITERALS: readonly (readonly [string, unknown])[] = [['true', true], ['false', false], ['null', null]];

class ParseError {
  constructor(
    readonly pos: number,
    readonly msg: string,
  ) {}
}

/**
 * Strict RFC 8259 parser. Unlike JSON.parse it reports duplicate keys (JSON_DUPLICATE_KEY) and gives
 * every error a JSON pointer. A leading BOM is skipped (the canonical check then flags the file).
 */
/**
 * With `pointerMap`, the result carries a PointerMap and every parse error carries a `range` (the error
 * position, or the repeated key). Without it, output is unchanged from P0.
 */
export function parseJson(text: string, opts: { pointerMap?: boolean } = {}): ParseResult {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const path: string[] = [];
  const dups: Diagnostic[] = [];
  const pointers = opts.pointerMap ? new Map<string, PointerEntry>() : undefined;
  let keySpan: Span | undefined; // the key of the property whose value is parsed next
  const withRange = (d: Diagnostic, span: Span): Diagnostic => (pointers ? { ...d, range: spanToRange(text, span) } : d);

  const fail = (msg: string, at = i): never => {
    throw new ParseError(at, msg);
  };
  const where = (at: number): string => {
    const before = text.slice(0, at);
    const line = before.split('\n').length;
    return `line ${line} column ${at - before.lastIndexOf('\n')}`;
  };
  const ws = (): void => {
    for (let c = text[i]; c === ' ' || c === '\t' || c === '\n' || c === '\r'; c = text[++i]);
  };
  const expect = (ch: string): void => {
    ws();
    if (text[i] !== ch) fail(`expected '${ch}'`);
    i++;
  };

  const string = (): string => {
    i++; // opening quote
    let out = '';
    let start = i;
    for (;;) {
      const c = text.charCodeAt(i);
      if (Number.isNaN(c)) fail('unterminated string');
      if (c === 0x22) {
        out += text.slice(start, i++);
        return out;
      }
      if (c < 0x20) fail('control character in string');
      if (c === 0x5c) {
        out += text.slice(start, i);
        const e = text[i + 1] ?? '';
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!HEX4.test(hex)) fail('invalid \\u escape');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          const s = ESCAPES[e];
          if (s === undefined) fail('invalid escape');
          out += s;
          i += 2;
        }
        start = i;
      } else i++;
    }
  };

  const value = (depth: number): unknown => {
    ws();
    if (!pointers) return bare(depth);
    const start = i;
    const key = keySpan;
    keySpan = undefined;
    const v = bare(depth);
    pointers.set(toPointer(path), key ? { start, end: i, key } : { start, end: i });
    return v;
  };

  const bare = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail(`nesting deeper than ${MAX_DEPTH}`);
    const c = text[i];
    if (c === '{') {
      i++;
      // Own data properties via defineProperty, so a "__proto__" key stays data, never a prototype.
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      ws();
      if (text[i] === '}') return i++, obj;
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected a string key');
        const keyAt = i;
        const key = string();
        const keyEnd = i;
        expect(':');
        path.push(key);
        if (seen.has(key)) {
          const d = diag('JSON_DUPLICATE_KEY', toPointer(path), null, `Duplicate key "${key}" at ${where(keyAt)}.`, `Keep one "${key}" key in this object and delete the other.`);
          dups.push(withRange(d, { start: keyAt, end: keyEnd }));
        }
        seen.add(key);
        keySpan = { start: keyAt, end: keyEnd };
        Object.defineProperty(obj, key, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        path.pop();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === '}') return i++, obj;
        else fail("expected ',' or '}'");
      }
    }
    if (c === '[') {
      i++;
      const arr: unknown[] = [];
      ws();
      if (text[i] === ']') return i++, arr;
      for (;;) {
        path.push(String(arr.length));
        arr.push(value(depth + 1));
        path.pop();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === ']') return i++, arr;
        else fail("expected ',' or ']'");
      }
    }
    if (c === '"') return string();
    if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(text);
      if (!m) return fail('invalid number');
      const n = Number(m[0]);
      if (!Number.isFinite(n)) fail('number out of range');
      i += m[0].length;
      return n;
    }
    for (const [lit, v] of LITERALS) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return v;
      }
    }
    return fail(c === undefined ? 'unexpected end of input' : `unexpected character ${JSON.stringify(c)}`);
  };

  try {
    const v = value(0);
    ws();
    if (i < text.length) fail('unexpected content after the JSON value');
    if (dups.length) return { ok: false, errors: dups };
    return pointers ? { ok: true, value: v, pointers } : { ok: true, value: v };
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    const d = diag('JSON_PARSE', toPointer(path), null, `Invalid JSON: ${e.msg} at ${where(e.pos)}.`, `Fix the JSON at ${where(e.pos)}; comments, trailing commas and single quotes are not allowed.`);
    return { ok: false, errors: [withRange(d, { start: e.pos, end: Math.min(e.pos + 1, text.length) })] };
  }
}
