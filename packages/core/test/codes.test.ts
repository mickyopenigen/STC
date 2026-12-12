import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CODES, applyOps, checkCanonical, load, modelKind, type Diagnostic } from '../src/index.js';

// One failing fixture per catalogue code: fixtures/errors/<CODE>/{input.json, expected.json}.
const dir = new URL('./fixtures/errors/', import.meta.url);
const codes = Object.keys(CODES);

// shortcut: runs load + canonical check only; #10 swaps this for validateText once the rules exist.
// Op codes: a fixture with ops.json applies that batch to input.json instead.
function diagnose(text: string, ops?: string): Diagnostic[] {
  const r = load(text, modelKind);
  if (!r.ok) return r.errors;
  if (ops === undefined) return checkCanonical(text, r.doc, modelKind);
  const applied = applyOps(r.doc, JSON.parse(ops), modelKind);
  return applied.ok ? [] : applied.errors;
}

describe('error-code catalogue', () => {
  it('has a fixture for every code and no orphan fixtures', () => {
    expect(readdirSync(dir).sort()).toEqual([...codes].sort());
  });

  it.each(codes)('%s fixture produces exactly that code', (code) => {
    const at = new URL(`${code}/`, dir);
    expect(existsSync(new URL('input.json', at))).toBe(true);
    const ops = new URL('ops.json', at);
    const got = diagnose(readFileSync(new URL('input.json', at), 'utf8'), existsSync(ops) ? readFileSync(ops, 'utf8') : undefined);
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual(
      JSON.parse(readFileSync(new URL('expected.json', at), 'utf8')),
    );
    for (const d of got) expect(d.severity).toBe(CODES[d.code].severity);
  });
});
