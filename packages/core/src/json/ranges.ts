import { fromPointer, toPointer, type Diagnostic } from '../validate/codes.js';
import { parseJson, type PointerMap } from './parse.js';
import { lineIndex, spanToRange, type Span } from './pos.js';

/**
 * The span to underline for `pointer`: a scalar's whole value; for an object or array, its property key
 * (or just its opening bracket at the root or in an array), so a squiggle never covers a whole block.
 * A pointer not in the map (e.g. a missing property) falls back to its nearest present ancestor.
 */
export function pointerSpan(text: string, pointers: PointerMap, pointer: string): Span | undefined {
  const segs = fromPointer(pointer);
  for (let n = segs.length; n >= 0; n--) {
    const e = pointers.get(toPointer(segs.slice(0, n)));
    if (!e) continue;
    const c = text[e.start];
    if (c !== '{' && c !== '[') return { start: e.start, end: e.end };
    return e.key ?? { start: e.start, end: e.start + 1 };
  }
  return undefined;
}

/**
 * Adds a `range` to every diagnostic that lacks one, from its `path` in `text`. When `text` is not JSON,
 * the diagnostics are its parse errors (from load/validate) and get the parser's own ranges.
 */
export function attachRanges(text: string, diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const parsed = parseJson(text, { pointerMap: true });
  if (!parsed.ok) {
    return diagnostics.map((d) => {
      if (d.range) return d;
      const twin = parsed.errors.find((e) => e.code === d.code && e.path === d.path && e.message === d.message);
      return twin?.range ? { ...d, range: twin.range } : d;
    });
  }
  const pointers = parsed.pointers!;
  const index = lineIndex(text);
  return diagnostics.map((d) => {
    if (d.range) return d;
    const span = pointerSpan(text, pointers, d.path);
    return span ? { ...d, range: spanToRange(index, span) } : d;
  });
}
