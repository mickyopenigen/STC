import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { CODES, applyOps, createRegistryView, load, mergeText, modelKind, registryKind, validateText, type Diagnostic, type RegistryView } from '../src/index.js';

// One failing fixture per catalogue code: fixtures/errors/<CODE>/{input.json, expected.json} (+ base.json, theirs.json for merge). A registry-kind input
// is detected by its $schema; a model input gets a registry when the fixture has registry.json. Registry model
// paths resolve against the fixture directory, and only files that exist are loaded.
const dir = new URL('./fixtures/errors/', import.meta.url);
const codes = Object.keys(CODES);

function viewFrom(text: string, at: URL): RegistryView {
  const reg = load(text, registryKind);
  if (!reg.ok) throw new Error(`fixture registry does not load: ${JSON.stringify(reg.errors)}`);
  const models = new Map<string, ModelDoc>();
  for (const m of reg.doc.models) {
    const file = new URL(m.path, at);
    if (!existsSync(file)) continue;
    const r = load(readFileSync(file, 'utf8'), modelKind);
    if (r.ok) models.set(m.id, r.doc);
  }
  return createRegistryView(reg.doc, models);
}

// Op codes: a fixture with ops.json applies that batch to input.json instead.
function diagnose(at: URL): Diagnostic[] {
  const input = readFileSync(new URL('input.json', at), 'utf8');
  const ops = new URL('ops.json', at);
  const base = new URL('base.json', at);
  if (existsSync(base)) {
    // Merge codes: input.json is ours, merged against base.json and theirs.json.
    const r = mergeText('model', readFileSync(base, 'utf8'), input, readFileSync(new URL('theirs.json', at), 'utf8'));
    return r.ok ? r.conflicts : r.errors;
  }
  if (existsSync(ops)) {
    const r = load(input, modelKind);
    if (!r.ok) return r.errors;
    const applied = applyOps(r.doc, JSON.parse(readFileSync(ops, 'utf8')), modelKind);
    return applied.ok ? [] : applied.errors;
  }
  const kind = /registry\.schema\.v1\.json/.test(input) ? 'registry' : 'model';
  const regFile = new URL('registry.json', at);
  const regText = kind === 'registry' ? input : existsSync(regFile) ? readFileSync(regFile, 'utf8') : undefined;
  return validateText(kind, input, { gate: 'validate', registry: regText === undefined ? undefined : viewFrom(regText, at) });
}

describe('error-code catalogue', () => {
  it('has a fixture for every code and no orphan fixtures', () => {
    expect(readdirSync(dir).sort()).toEqual([...codes].sort());
  });

  // Compile-target codes (fixture has from.json) need the target, so packages/generators/test runs those fixtures.
  it.each(codes.filter((c) => !existsSync(new URL(`${c}/from.json`, dir))))('%s fixture produces exactly that code', (code) => {
    const at = new URL(`${code}/`, dir);
    expect(existsSync(new URL('input.json', at))).toBe(true);
    const got = diagnose(at);
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual(
      JSON.parse(readFileSync(new URL('expected.json', at), 'utf8')),
    );
    for (const d of got) expect(d.severity).toBe(CODES[d.code].severity);
  });
});

describe('validateText', () => {
  const docs = new URL('./fixtures/docs/', import.meta.url);
  const sample = readFileSync(new URL('model.json', docs), 'utf8');

  it('reports no errors on the sample model, only unchecked cross-model warnings', () => {
    const got = validateText('model', sample, { gate: 'apply' });
    expect(new Set(got.map((d) => d.code))).toEqual(new Set(['REF_CROSS_UNCHECKED']));
  });

  it('skips FMT_NOT_CANONICAL outside the validate gate', () => {
    const text = readFileSync(new URL('FMT_NOT_CANONICAL/input.json', dir), 'utf8');
    expect(validateText('model', text, { gate: 'validate' }).map((d) => d.code)).toEqual(['FMT_NOT_CANONICAL']);
    expect(validateText('model', text, { gate: 'check' })).toEqual([]);
  });

  it('checks attribute refs inside Expr trees', () => {
    const text = sample.replace('"attr": "att_closed_date"', '"attr": "att_gone"');
    const got = validateText('model', text, { gate: 'apply' }).filter((d) => d.severity === 'error');
    expect(got.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'REF_DANGLING', path: '/objects/1/rules/0/expr/args/0/arg/attr' },
    ]);
  });
});
