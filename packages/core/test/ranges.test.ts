import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ModelDoc } from '@stc/schema';
import {
  attachRanges,
  createRegistryView,
  diag,
  lineIndex,
  load,
  modelKind,
  offsetToPos,
  parseJson,
  pointerSpan,
  registryKind,
  validateText,
  type Diagnostic,
  type Range,
} from '../src/index.js';

/** The text a range covers, mapped back through the line index. */
function slice(text: string, r: Range): string {
  const ix = lineIndex(text);
  return text.slice(ix[r.start.line]! + r.start.character, ix[r.end.line]! + r.end.character);
}

describe('line index', () => {
  it('maps offsets to zero-based line and UTF-16 character', () => {
    const text = 'ab\ncd\r\n\u{1F600}x';
    const ix = lineIndex(text);
    expect(ix).toEqual([0, 3, 7]);
    expect(offsetToPos(ix, 0)).toEqual({ line: 0, character: 0 });
    expect(offsetToPos(ix, 2)).toEqual({ line: 0, character: 2 }); // the '\n' itself ends line 0
    expect(offsetToPos(ix, 4)).toEqual({ line: 1, character: 1 });
    expect(offsetToPos(ix, 5)).toEqual({ line: 1, character: 2 }); // '\r' stays on its line
    expect(offsetToPos(ix, 9)).toEqual({ line: 2, character: 2 }); // the emoji is two code units
    expect(offsetToPos(ix, text.length)).toEqual({ line: 2, character: 3 });
  });
});

describe('parseJson pointer map', () => {
  const text = '{\n  "a": [1, {"b": "x"}],\n  "c": null\n}\n';

  it('records every value with its key span', () => {
    const r = parseJson(text, { pointerMap: true });
    if (!r.ok) throw new Error('parse failed');
    const got = Object.fromEntries(
      [...r.pointers!].map(([p, e]) => [p, { value: text.slice(e.start, e.end), key: e.key && text.slice(e.key.start, e.key.end) }]),
    );
    expect(got).toEqual({
      '': { value: text.trimEnd(), key: undefined },
      '/a': { value: '[1, {"b": "x"}]', key: '"a"' },
      '/a/0': { value: '1', key: undefined },
      '/a/1': { value: '{"b": "x"}', key: undefined },
      '/a/1/b': { value: '"x"', key: '"b"' },
      '/c': { value: 'null', key: '"c"' },
    });
  });

  it('escapes pointer segments and counts a leading BOM', () => {
    const t = '﻿{"a/b~c": 1}';
    const r = parseJson(t, { pointerMap: true });
    if (!r.ok) throw new Error('parse failed');
    const e = r.pointers!.get('/a~1b~0c')!;
    expect(t.slice(e.start, e.end)).toBe('1');
  });

  it('leaves P0 output unchanged without the option', () => {
    expect(parseJson(text)).toEqual({ ok: true, value: { a: [1, { b: 'x' }], c: null } });
    const bad = parseJson('{"a": }');
    expect(bad.ok || bad.errors[0]!.range).toBe(undefined);
  });

  it('gives parse errors the error position and duplicate keys the repeated key', () => {
    const broken = '{\n  "a": tru\n}';
    const r = parseJson(broken, { pointerMap: true });
    if (r.ok) throw new Error('expected failure');
    expect(r.errors[0]!.range).toEqual({ start: { line: 1, character: 7 }, end: { line: 1, character: 8 } });

    const dup = '{\n  "a": 1,\n  "a": 2\n}';
    const d = parseJson(dup, { pointerMap: true });
    if (d.ok) throw new Error('expected failure');
    expect(d.errors[0]!.code).toBe('JSON_DUPLICATE_KEY');
    expect(slice(dup, d.errors[0]!.range!)).toBe('"a"');
    expect(d.errors[0]!.range!.start.line).toBe(2);
  });
});

describe('pointerSpan', () => {
  const text = '{"objs": [{"id": "x", "tags": []}]}';
  const r = parseJson(text, { pointerMap: true });
  if (!r.ok) throw new Error('parse failed');
  const at = (p: string): string | undefined => {
    const s = pointerSpan(text, r.pointers!, p);
    return s && text.slice(s.start, s.end);
  };

  it('underlines a scalar value, a container key, or a bracket with no key', () => {
    expect(at('/objs/0/id')).toBe('"x"');
    expect(at('/objs/0/tags')).toBe('"tags"');
    expect(at('/objs/0')).toBe('{');
    expect(at('')).toBe('{');
  });

  it('falls back to the nearest ancestor for a missing pointer', () => {
    expect(at('/objs/0/name')).toBe('{');
    expect(at('/objs/7/id')).toBe('"objs"');
  });
});

describe('attachRanges', () => {
  it('keeps an existing range and ranges a validator error at its path', () => {
    const text = '{\n  "x": {\n    "y": 5\n  }\n}\n';
    const fixed = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const got = attachRanges(text, [{ ...diag('SCHEMA_INVALID', '/x/y', null, 'm'), range: fixed }, diag('SCHEMA_INVALID', '/x/y', null, 'm')]);
    expect(got[0]!.range).toBe(fixed);
    expect(got[1]!.range).toEqual({ start: { line: 2, character: 9 }, end: { line: 2, character: 10 } });
  });

  it('ranges parse errors reported by validateText', () => {
    const text = '{\n  "a": 1,\n  "a": 2\n}';
    const got = attachRanges(text, validateText('model', text, { gate: 'validate' }));
    expect(got.map((d) => [d.code, d.range?.start.line])).toEqual([['JSON_DUPLICATE_KEY', 2]]);
  });

  // Every validate-gate error fixture: each diagnostic gets a range inside the file that covers the
  // value (or key) at its path, or the nearest ancestor when the path names something absent.
  const dir = new URL('./fixtures/errors/', import.meta.url);
  const codes = readdirSync(dir).filter((c) => !['ops.json', 'registry.json', 'from.json'].some((f) => existsSync(new URL(`${c}/${f}`, dir))));

  it.each(codes)('%s fixture diagnostics get ranges', (code) => {
    const text = readFileSync(new URL(`${code}/input.json`, dir), 'utf8');
    const kind = /registry\.schema\.v1\.json/.test(text) ? 'registry' : 'model';
    const diags: Diagnostic[] = validateText(kind, text, { gate: 'validate', registry: kind === 'registry' ? viewOf(text, new URL(`${code}/`, dir)) : undefined });
    expect(diags.length).toBeGreaterThan(0);
    const end = offsetToPos(lineIndex(text), text.length);
    for (const d of attachRanges(text, diags)) {
      const r = d.range!;
      expect(r, `${d.code} at ${d.path}`).toBeDefined();
      const le = (a: typeof r.start, b: typeof r.start): boolean => a.line < b.line || (a.line === b.line && a.character <= b.character);
      expect(le(r.start, r.end) && le(r.end, end)).toBe(true);
      if (d.code !== 'JSON_PARSE') expect(slice(text, r).length).toBeGreaterThan(0);
    }
  });

  it('points a schema error at the offending value', () => {
    const text = readFileSync(new URL('SCHEMA_INVALID/input.json', dir), 'utf8');
    const [d] = attachRanges(text, validateText('model', text, { gate: 'validate' }));
    const p = parseJson(text, { pointerMap: true });
    if (!p.ok) throw new Error('fixture does not parse');
    const span = pointerSpan(text, p.pointers!, d!.path)!;
    expect(slice(text, d!.range!)).toBe(text.slice(span.start, span.end));
  });
});

/** As in codes.test.ts: a registry fixture validates against itself plus whichever model files it lists that exist. */
function viewOf(text: string, at: URL): ReturnType<typeof createRegistryView> {
  const reg = load(text, registryKind);
  if (!reg.ok) throw new Error('fixture registry does not load');
  const models = new Map<string, ModelDoc>();
  for (const m of reg.doc.models) {
    const file = new URL(m.path, at);
    const r = existsSync(file) ? load(readFileSync(file, 'utf8'), modelKind) : undefined;
    if (r?.ok) models.set(m.id, r.doc);
  }
  return createRegistryView(reg.doc, models);
}
