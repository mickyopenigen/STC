import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import {
  CODES,
  applyOps,
  applyText,
  createRegistryView,
  load,
  mergeText,
  modelKind,
  physicalizeText,
  registryKind,
  validateText,
  type Diagnostic,
  type Fix,
  type RegistryView,
} from '../src/index.js';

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

  // Compile-target codes (fixture has from.json) need the target, so packages/generators/test runs those fixtures;
  // likewise DQ codes (fixture has model.json) run in packages/dq/test.
  it.each(codes.filter((c) => !['from.json', 'model.json'].some((f) => existsSync(new URL(`${c}/${f}`, dir)))))('%s fixture produces exactly that code', (code) => {
    const at = new URL(`${code}/`, dir);
    expect(existsSync(new URL('input.json', at))).toBe(true);
    const got = diagnose(at);
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual(
      JSON.parse(readFileSync(new URL('expected.json', at), 'utf8')),
    );
    for (const d of got) expect(d.severity).toBe(CODES[d.code].severity);
  });
});

describe('fix and explain text', () => {
  it.each(codes)('%s has a one-line fix and a longer explanation', (code) => {
    const c = CODES[code as keyof typeof CODES];
    expect(c.fix.trim()).not.toBe('');
    expect(c.fix).not.toContain('\n');
    expect(c.explain.length).toBeGreaterThan(c.fix.length);
  });
});

describe('machine-applicable fixes', () => {
  /** Applies a fix the way a shell would: ops through applyText, then physicalize when asked. */
  function applyFix(kind: 'model' | 'registry', text: string, fix: Fix, registry?: RegistryView): string {
    const r = applyText(kind, text, fix.ops, { registry });
    if (!r.ok) throw new Error(`${fix.title}: ${JSON.stringify(r.errors)}`);
    if (!fix.physicalize) return r.text;
    const p = physicalizeText(r.text, { registry });
    if (!p.ok) throw new Error(`${fix.title}: ${JSON.stringify(p.errors)}`);
    return p.text;
  }

  // Validate-gate fixtures: every offered fix clears its diagnostic. Apply-gate (ops.json) fixes replace the failing op.
  const fixed = codes.filter((c) => !['from.json', 'base.json', 'model.json'].some((f) => existsSync(new URL(`${c}/${f}`, dir))));
  it.each(fixed)('%s: every offered fix clears its diagnostic', (code) => {
    const at = new URL(`${code}/`, dir);
    const input = readFileSync(new URL('input.json', at), 'utf8');
    const opsFile = new URL('ops.json', at);
    for (const d of diagnose(at)) {
      for (const fix of d.fixes ?? []) {
        if (existsSync(opsFile)) {
          const ops = JSON.parse(readFileSync(opsFile, 'utf8')) as object[];
          const doc = (load(input, modelKind) as { doc: ModelDoc }).doc;
          const r = applyOps(doc, [...ops.slice(0, d.opIndex), ...fix.ops, ...ops.slice((d.opIndex ?? ops.length) + 1)] as never[], modelKind);
          expect(r.ok, JSON.stringify(r)).toBe(true);
          continue;
        }
        const kind = /registry\.schema\.v1\.json/.test(input) ? 'registry' : 'model';
        const regFile = new URL('registry.json', at);
        const registry = kind === 'model' && existsSync(regFile) ? viewFrom(readFileSync(regFile, 'utf8'), at) : undefined;
        const after = validateText(kind, applyFix(kind, input, fix, registry), { gate: 'validate', registry });
        expect(after.filter((x) => x.code === d.code && x.path === d.path)).toEqual([]);
      }
    }
  });

  it.each(['PHYSICAL_DRIFT', 'REF_DANGLING', 'OP_STILL_REFERENCED', 'PHYS_PARAM_INVALID', 'TABLE_NO_PRIMARY_KEY'])('the %s fixture offers a fix', (code) => {
    expect(diagnose(new URL(`${code}/`, dir)).some((d) => d.fixes?.length)).toBe(true);
  });

  it('NAMING_STYLE on a pinned name offers to follow the logical name first, then to pin the conforming name', () => {
    const doc = JSON.parse(readFileSync(new URL('NAMING_VIOLATION/input.json', dir), 'utf8')) as ModelDoc;
    doc.settings = {};
    doc.objects[0]!.physicalization = { pattern: '1:1', params: { columns: [{ attr: 'att_order_id', physicalName: 'OrderId' }] } };
    const text = JSON.stringify(doc);
    const d = validateText('model', text, { gate: 'validate' }).find((x) => x.code === 'NAMING_STYLE');
    expect(d?.path).toBe('/objects/0/physicalization/params/columns/0/physicalName');
    expect(d?.hint).toBe('Follow the logical name (in a terminal: stc unpin), or pin "orderid" instead.');
    expect(d?.fixes?.map((f) => f.title)).toEqual(['Follow the logical name instead of "OrderId"', 'Pin "orderid" instead of "OrderId"']);
    for (const fix of d!.fixes!) {
      const after = validateText('model', applyFix('model', text, fix), { gate: 'validate' });
      expect(after.filter((x) => x.severity === 'error' || x.code === 'NAMING_STYLE')).toEqual([]);
    }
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
