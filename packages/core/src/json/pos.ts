import type { Pos } from '../validate/codes.js';

/** A half-open span of UTF-16 offsets into a text. */
export interface Span {
  start: number;
  end: number;
}

export type Range = { start: Pos; end: Pos };

/** Offsets at which each line starts. Lines break on '\n'; a '\r' before it stays on its line. */
export type LineIndex = readonly number[];

export function lineIndex(text: string): LineIndex {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** Zero-based line and UTF-16 character, as VS Code and LSP count them. */
export function offsetToPos(index: LineIndex, offset: number): Pos {
  let lo = 0;
  let hi = index.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - index[lo]! };
}

export function spanToRange(index: LineIndex | string, span: Span): Range {
  const ix = typeof index === 'string' ? lineIndex(index) : index;
  return { start: offsetToPos(ix, span.start), end: offsetToPos(ix, span.end) };
}
