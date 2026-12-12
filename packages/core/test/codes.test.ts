import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CODES, checkCanonical, load, modelKind, type Diagnostic } from '../src/index.js';

// One failing fixture per catalogue code: fixtures/errors/<CODE>/{input.json, expected.json}.
const dir = new URL('./fixtures/errors/', import.meta.url);
const codes = Object.keys(CODES);

// shortcut: runs load + canonical check only; #10 swaps this for validateText once the rules exist.
function diagnose(text: string): Diagnostic[] {
  const r = load(text, modelKind);
  return r.ok ? checkCanonical(text, r.doc, modelKind) : r.errors;
}

describe('error-code catalogue', () => {
  it('has a fixture for every code and no orphan fixtures', () => {
    expect(readdirSync(dir).sort()).toEqual([...codes].sort());
  });

  it.each(codes)('%s fixture produces exactly that code', (code) => {
    const at = new URL(`${code}/`, dir);
    expect(existsSync(new URL('input.json', at))).toBe(true);
    const got = diagnose(readFileSync(new URL('input.json', at), 'utf8'));
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual(
      JSON.parse(readFileSync(new URL('expected.json', at), 'utf8')),
    );
    for (const d of got) expect(d.severity).toBe(CODES[d.code].severity);
  });
});
