import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseJson } from '../src/index.js';

const errorsOf = (text: string) => {
  const r = parseJson(text);
  if (r.ok) throw new Error('expected a parse failure');
  return r.errors.map(({ code, path, objectId }) => ({ code, path, objectId }));
};

describe('parseJson', () => {
  it('agrees with JSON.parse on any JSON value, compact or indented', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.boolean(), (v, pretty) => {
        const text = JSON.stringify(v, null, pretty ? 2 : undefined);
        expect(parseJson(text)).toEqual({ ok: true, value: JSON.parse(text) });
      }),
    );
  });

  it('reports every duplicate key with its pointer', () => {
    expect(errorsOf('{"a":1,"b":{"c":[{"d":1,"d":2}]},"a":3}')).toEqual([
      { code: 'JSON_DUPLICATE_KEY', path: '/b/c/0/d', objectId: null },
      { code: 'JSON_DUPLICATE_KEY', path: '/a', objectId: null },
    ]);
    expect(errorsOf('{"a/b~":1,"a/b~":1}')[0]?.path).toBe('/a~1b~0');
  });

  it.each([
    ['trailing comma', '{"a":[1,]}', '/a/1'],
    ['comment', '{"a":1 // c\n}', ''],
    ['single quotes', "{'a':1}", ''],
    ['NaN', '{"a":NaN}', '/a'],
    ['leading zero', '[01]', ''],
    ['lone minus', '[-]', '/0'],
    ['number overflow', '[1e999]', '/0'],
    ['raw control char', '["a\tb"]', '/0'],
    ['bad escape', '["\\x"]', '/0'],
    ['short \\u escape', '["\\u12"]', '/0'],
    ['unterminated', '{"a":"x', '/a'],
    ['trailing content', '{} {}', ''],
    ['empty input', '', ''],
    ['too deep', '['.repeat(600), '/0/0/0/0'],
  ])('rejects %s with JSON_PARSE', (_why, text, pathPrefix) => {
    const [e, ...rest] = errorsOf(text);
    expect(rest).toEqual([]);
    expect(e?.code).toBe('JSON_PARSE');
    expect(e?.path.startsWith(pathPrefix)).toBe(true);
  });

  it('reports line and column', () => {
    const r = parseJson('{\n  "a": tru\n}');
    expect(!r.ok && r.errors[0]?.message).toMatch(/line 2 column 8/);
  });

  it('keeps "__proto__" as plain data', () => {
    const r = parseJson('{"__proto__":{"polluted":true}}');
    expect(r.ok).toBe(true);
    const v = (r as { value: Record<string, unknown> }).value;
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('skips a leading BOM', () => {
    expect(parseJson('﻿{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
  });
});
