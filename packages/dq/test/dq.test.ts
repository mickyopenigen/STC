import { readdirSync, readFileSync } from 'node:fs';
import { applyOps, createRegistryView, load, modelKind, registryKind, serialize, type RegistryView } from '@stc/core';
import type { DqDoc, DqOp, ModelDoc, Scenario } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { asExpectation, checkSatisfiable, dqKind, newDq, seed, toSql } from '../src/index.js';
import { businessKey, rolledUpInto } from '../src/resolve.js';

const read = (url: URL): string => readFileSync(url, 'utf8');
const fx = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
function loadOk<D>(text: string, kind: Parameters<typeof load<D>>[1]): D {
  const r = load<D>(text, kind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
}

const lending = loadOk<ModelDoc>(read(fx('lending.model.json')), modelKind);
const viewOf = (...models: ModelDoc[]): RegistryView =>
  createRegistryView({ formatVersion: '1.0', models: models.map((m) => ({ id: m.model.id, path: `${m.model.id}.model.json` })), links: [] }, new Map(models.map((m) => [m.model.id, m])));
const view = viewOf(lending);
const sample = loadOk<DqDoc>(read(fx('lending.dq.json')), dqKind);

// The example registry, loaded the way the CLI does.
const examples = new URL('../../../examples/retail-lending/models/', import.meta.url);
const exReg = loadOk(read(new URL('registry.json', examples)), registryKind);
const exModels = new Map(exReg.models.map((m): [string, ModelDoc] => [m.id, loadOk<ModelDoc>(read(new URL(m.path, examples)), modelKind)]));
const exView = createRegistryView(exReg, exModels);

function seeded(model: ModelDoc, v: RegistryView): string {
  const r = applyOps(newDq(model.model.id), seed(model, v), dqKind, { registry: v });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return serialize(r.doc, dqKind);
}

describe('seed', () => {
  it.each([...exModels.keys()])('is valid and byte-stable on the example model %s', (id) => {
    const text = seeded(exModels.get(id)!, exView);
    expect(seeded(exModels.get(id)!, exView)).toBe(text);
    expect(checkSatisfiable(exModels.get(id)!, loadOk<DqDoc>(text, dqKind), exView)).toEqual([]);
    expectGolden(import.meta.url, `seed/${id}.dq.json`, text);
  });

  it('derives every meta-model rule kind from the fixture model', () => {
    const text = seeded(lending, view);
    expect(seeded(structuredClone(lending), view)).toBe(text);
    expectGolden(import.meta.url, 'seed/lending.dq.json', text);
  });
});

describe('toSql (duckdb)', () => {
  it('compiles every expectation kind to golden SQL', () => {
    const kinds = new Set(sample.expectations.map((e) => e.check.kind));
    expect(kinds.size).toBe(11);
    const text = sample.expectations.map((e) => `-- ${e.id} (${e.check.kind})\n${toSql(e, 'duckdb', lending, view)};\n`).join('\n');
    expectGolden(import.meta.url, 'lending.duckdb.sql', text);
  });

  it('compiles seeded expectations on the example registry, cross-model VVLs and links included', () => {
    const product = exModels.get('product')!;
    const customer = exModels.get('customer')!;
    const sql = (m: ModelDoc): string => seed(m, exView).map(asExpectation).map((e) => `-- ${e.id}\n${toSql(e, 'duckdb', m, exView)};\n`).join('\n');
    expectGolden(import.meta.url, 'retail-lending.duckdb.sql', sql(product) + '\n' + sql(customer));
  });

  it('versions of a split subtype with history are keyed by its supertype business key (D68)', () => {
    const party = loadOk<ModelDoc>(read(new URL('../../core/test/__golden__/physical.subtype.split.history.party.json', import.meta.url)), modelKind);
    const e = seed(party).map(asExpectation).find((x) => x.check.kind === 'noOverlap' && x.check.object === 'obj_person');
    expect(toSql(e!, 'duckdb', party)).toContain('FROM "party"."person" QUALIFY max(coalesce("valid_to", CAST(\'infinity\' AS TIMESTAMP))) OVER (PARTITION BY "party_number"');
    const rolled = loadOk<ModelDoc>(read(new URL('../../core/test/__golden__/physical.subtype.rollup.history.party.json', import.meta.url)), modelKind);
    const own = { ...rolled, objects: rolled.objects.map((o) => (o.id === 'obj_person' ? { ...o, physicalization: { pattern: '1:1' as const, history: 'scd2' as const } } : o)) };
    expect(seed(own).filter((x) => x.check.kind === 'noOverlap').map((x) => x.check)).toEqual([{ kind: 'noOverlap', object: 'obj_party' }]);
  });

  it('multi-level kinds (D70): versions key by the root business key at every level; rolled-up kinds follow the root', () => {
    const golden = (name: string): ModelDoc => loadOk<ModelDoc>(read(new URL(`../../core/test/__golden__/physical.${name}.party.json`, import.meta.url)), modelKind);
    const split = golden('subtype.split.tree.history');
    const noOverlap = (m: ModelDoc, object: string): string => toSql(seed(m).map(asExpectation).find((x) => x.check.kind === 'noOverlap' && x.check.object === object)!, 'duckdb', m);
    expect(noOverlap(split, 'obj_organization')).toContain('FROM "party"."organization" QUALIFY max(coalesce("valid_to", CAST(\'infinity\' AS TIMESTAMP))) OVER (PARTITION BY "party_number"');
    expect(noOverlap(split, 'obj_company')).toContain('FROM "party"."company" QUALIFY max(coalesce("valid_to", CAST(\'infinity\' AS TIMESTAMP))) OVER (PARTITION BY "party_number"');
    // Rollup with history on the root: one versioned table; history set on a grandchild kind is the root's to decide.
    const rollup = golden('subtype.rollup.tree');
    const versioned = { ...rollup, objects: rollup.objects.map((o) => (o.id === 'obj_party' ? { ...o, physicalization: { pattern: 'subtype.rollup' as const, history: 'scd2' as const } } : o.id === 'obj_company' ? { ...o, physicalization: { pattern: '1:1' as const, history: 'scd2' as const } } : o)) };
    expect(seed(versioned).filter((x) => x.check.kind === 'noOverlap').map((x) => x.check)).toEqual([{ kind: 'noOverlap', object: 'obj_party' }]);
    const company = versioned.objects.find((o) => o.id === 'obj_company')!;
    expect(rolledUpInto(company, versioned)?.id).toBe('obj_party');
    expect(businessKey(company, versioned)).toEqual(['att_party_number']);
  });

  it('resolves declared FK attributes, and joins a composite FK on every column (D75)', () => {
    const m = loadOk<ModelDoc>(read(new URL('../../core/test/__golden__/physical.identifying.instalments.json', import.meta.url)), modelKind);
    const sql = seed(m).map(asExpectation).map((e) => `-- ${e.id}\n${toSql(e, 'duckdb', m)};\n`).join('\n');
    expectGolden(import.meta.url, 'identifying.duckdb.sql', sql);
  });

  it('quotes identifiers and string literals', () => {
    const e = { id: 'exp_q', name: 'q', severity: 'error', source: 'human', check: { kind: 'rowRule', object: 'obj_facility', expr: { op: 'eq', left: { attr: 'att_reference' }, right: { value: "O'Brien" } } } } as const;
    expect(toSql(e, 'duckdb', lending, view)).toBe(`SELECT * FROM "lending"."facility" WHERE ("reference" = 'O''Brien') IS FALSE`);
  });
});

describe('dq document kind', () => {
  it('loads, validates and serializes the sample canonically', () => {
    expect(checkSatisfiable(lending, sample, view)).toEqual([]);
    const text = serialize(sample, dqKind);
    expect(serialize(loadOk<DqDoc>(text, dqKind), dqKind)).toBe(text);
  });

  it('derives IDs from names and inverts every op exactly', () => {
    const ops: DqOp[] = [
      { op: 'addExpectation', name: 'Balance is present', severity: 'error', source: 'human', check: { kind: 'notNull', attr: 'att_balance' } },
      { op: 'addScenario', name: 'Swap', kind: 'edge', object: 'obj_facility', source: 'agent', predicate: { op: 'eq', left: { attr: 'att_facility_type' }, right: { value: 'SWAP' } }, coverage: { minRows: 1 } },
      { op: 'removeScenario', id: 'scn_matured_swap' },
      { op: 'removeScenario', id: 'scn_swap' },
      { op: 'removeExpectation', id: 'exp_balance_not_null' },
    ];
    const r = applyOps(sample, ops, dqKind, { registry: view });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.applied.map((o) => ('id' in o ? o.id : undefined))).toEqual(['exp_balance_is_present', 'scn_swap_2', 'scn_matured_swap', 'scn_swap', 'exp_balance_not_null']);
    const back = applyOps(r.doc, r.inverse, dqKind, { registry: view });
    if (!back.ok) throw new Error(JSON.stringify(back.errors));
    expect(serialize(back.doc, dqKind)).toBe(serialize(sample, dqKind));
  });

  it('rejects taken IDs, missing targets and removing a scenario others depend on', () => {
    const codes = (ops: DqOp[]): string[] => {
      const r = applyOps(sample, ops, dqKind, { registry: view });
      return r.ok ? [] : r.errors.map((d) => d.code);
    };
    expect(codes([{ op: 'addExpectation', id: 'exp_balance_range', name: 'x', severity: 'error', source: 'human', check: { kind: 'notNull', attr: 'att_balance' } }])).toEqual(['OP_ID_TAKEN']);
    expect(codes([{ op: 'removeExpectation', id: 'exp_gone' }])).toEqual(['OP_TARGET_NOT_FOUND']);
    expect(codes([{ op: 'removeScenario', id: 'scn_swap' }])).toEqual(['OP_STILL_REFERENCED']);
  });

  it('refuses an op batch that leaves a dangling reference or unknown VVL code', () => {
    const r = applyOps(sample, [
      { op: 'addExpectation', name: 'Gone', severity: 'error', source: 'human', check: { kind: 'notNull', attr: 'att_gone' } },
      { op: 'addScenario', name: 'Bad code', kind: 'valid', object: 'obj_facility', source: 'human', predicate: { op: 'in', left: { attr: 'att_facility_type' }, values: ['NOPE'] }, coverage: { minRows: 1 } },
    ], dqKind, { registry: view });
    expect(r.ok ? [] : r.errors.map(({ code, path, opIndex }) => ({ code, path, opIndex }))).toEqual([
      { code: 'REF_DANGLING', path: '/expectations/19/check/attr', opIndex: 0 },
      { code: 'VVL_CODE_UNKNOWN', path: '/scenarios/5/predicate/values/0', opIndex: 1 },
    ]);
  });

  it('warns, without failing, when no registry is given to find the model', () => {
    const r = applyOps(sample, [], dqKind, {});
    expect(r.ok).toBe(true);
    expect(dqKind.rules[0]!.check(sample, {}).map((d) => [d.code, d.severity])).toEqual([['REF_CROSS_UNCHECKED', 'warning']]);
  });
});

// One fixture per blocking-rule type: a scenario no row can match, and the rule it reports.
describe('satisfiability', () => {
  const swap = { op: 'eq', left: { attr: 'att_facility_type' }, right: { value: 'SWAP' } } as const;
  const isNull = (attr: string) => ({ op: 'isNull', arg: { attr } }) as const;
  const cmp = (op: 'lt' | 'le' | 'gt' | 'ge' | 'eq', attr: string, value: string | number) => ({ op, left: { attr }, right: { value } }) as const;
  const exp = (id: string, check: object, extra: object = {}) => ({ id, name: id, severity: 'error', source: 'human', check, ...extra });
  const scn = (predicate: object, extra: object = {}): Scenario => ({ id: 'scn_x', name: 'x', kind: 'valid', object: 'obj_facility', source: 'human', predicate, coverage: { minRows: 1 }, ...extra }) as Scenario;
  const run = (scenario: Scenario, expectations: object[] = []): string[] =>
    checkSatisfiable(lending, { ...newDq('lending'), expectations, scenarios: [scenario] } as DqDoc, view).map((d) => `${d.code} ${d.path}: ${d.message}`);
  const blocked = (path: string, why: string): string[] => [`DQ_SCENARIO_UNSATISFIABLE /scenarios/0/${path}: No row can match scn_x: ${why}.`];

  it.each([
    ['its own predicate', scn({ op: 'and', args: [cmp('gt', 'att_balance', 10), cmp('lt', 'att_balance', 5)] }), [], blocked('predicate', 'its predicate contradicts itself')],
    ['notNull', scn(isNull('att_maturity_date')), [exp('exp_m', { kind: 'notNull', attr: 'att_maturity_date' })], blocked('predicate', 'its predicate contradicts expectation exp_m (notNull)')],
    ['inVvl (a deprecated code)', scn(cmp('eq', 'att_facility_type', 'LEGACY')), [exp('exp_t', { kind: 'inVvl', attr: 'att_facility_type' })], blocked('predicate', 'its predicate contradicts expectation exp_t (inVvl)')],
    ['range (date bound)', scn(cmp('lt', 'att_maturity_date', '1999-01-01')), [exp('exp_r', { kind: 'range', attr: 'att_maturity_date', min: '2000-01-01' })], blocked('predicate', 'its predicate contradicts expectation exp_r (range)')],
    ['format', scn(cmp('eq', 'att_account_number', 'XX1'), { object: 'obj_account' }), [exp('exp_f', { kind: 'format', attr: 'att_account_number', pattern: '[A-Z]{2}[0-9]{6}' })], blocked('predicate', 'its predicate contradicts expectation exp_f (format)')],
    ['unique', scn(cmp('eq', 'att_reference', 'R1'), { coverage: { minRows: 3 } }), [exp('exp_u', { kind: 'unique', attrs: ['att_reference'] })], blocked('coverage', 'its coverage target of 3 rows exceeds what expectation exp_u (unique) allows')],
    ['rowRule (attribute against attribute)', scn({ op: 'and', args: [cmp('ge', 'att_start_date', '2024-01-01'), cmp('lt', 'att_maturity_date', '2023-01-01')] }), [exp('exp_rr', { kind: 'rowRule', object: 'obj_facility', expr: { op: 'gt', left: { attr: 'att_maturity_date' }, right: { attr: 'att_start_date' } } })], blocked('predicate', 'its predicate contradicts expectation exp_rr (rowRule)')],
    ['rowCount', scn(swap, { coverage: { minRows: 50 } }), [exp('exp_rc', { kind: 'rowCount', object: 'obj_facility', max: 10 })], blocked('coverage', 'its coverage target of 50 rows exceeds what expectation exp_rc (rowCount) allows')],
    ['applicableWhen-scoped expectation', scn({ op: 'and', args: [swap, cmp('lt', 'att_maturity_date', '2020-01-01')] }), [exp('exp_aw', { kind: 'range', attr: 'att_maturity_date', min: '2021-01-01' }, { applicableWhen: swap })], blocked('predicate', 'its predicate contradicts expectation exp_aw (range)')],
    ['model nullability', scn(isNull('att_balance')), [], blocked('predicate', 'its predicate contradicts the model (Facility.Balance is not null)')],
    ['model VVL', scn(cmp('eq', 'att_facility_type', 'LEGACY')), [], blocked('predicate', 'its predicate contradicts the model (Facility.Facility type is a vvl_facility_type code)')],
    ['model min/max', scn(cmp('gt', 'att_balance', 2000000)), [], blocked('predicate', 'its predicate contradicts the model (Facility.Balance is in range)')],
    ['model pattern', scn(cmp('eq', 'att_account_number', 'AC12'), { object: 'obj_account' }), [], blocked('predicate', 'its predicate contradicts the model (Account.Account number matches its pattern)')],
    ['model unique', scn(cmp('eq', 'att_reference', 'R1'), { coverage: { minRows: 2 } }), [], blocked('coverage', 'its coverage target of 2 rows exceeds what the model (Facility.Reference is unique) allows')],
    ['model rule', scn({ op: 'and', args: [cmp('ge', 'att_start_date', '2024-01-01'), cmp('le', 'att_maturity_date', '2024-01-01')] }), [], blocked('predicate', 'its predicate contradicts the model (Facility: Matures after start)')],
    ['model applicableWhen (swap without notional)', scn({ op: 'and', args: [swap, isNull('att_notional')] }), [], blocked('predicate', 'its predicate contradicts the model (Facility.Notional is not null)')],
  ])('reports a scenario blocked by %s', (_type, scenario, expectations, expected) => {
    expect(run(scenario, expectations)).toEqual(expected);
  });

  it.each([
    ['a violation scenario that breaks a rule', scn(isNull('att_balance'), { kind: 'violation' })],
    ['an applicableWhen the predicate does not entail', scn({ op: 'and', args: [cmp('eq', 'att_facility_type', 'TERM_LOAN'), isNull('att_notional')] })],
    ['a NULL operand, which passes a row rule', scn({ op: 'and', args: [isNull('att_maturity_date'), cmp('ge', 'att_start_date', '2024-01-01')] })],
    ['an OR it does not analyse', scn({ op: 'or', args: [isNull('att_balance'), cmp('gt', 'att_balance', 1)] })],
    ['a unique key under minShare', scn(cmp('eq', 'att_reference', 'R1'), { coverage: { minShare: 0.5 } })],
  ])('accepts %s', (_what, scenario) => {
    expect(run(scenario, [exp('exp_w', { kind: 'notNull', attr: 'att_maturity_date' }, { severity: 'warning' })])).toEqual([]);
  });
});

// DQ catalogue codes keep their fixture in core (one per code, see core codes.test.ts); a model.json marks them as DQ.
describe('DQ error-code fixtures', () => {
  const dir = new URL('../../core/test/fixtures/errors/', import.meta.url);
  const dqCodes = readdirSync(dir).filter((c) => readdirSync(new URL(`${c}/`, dir)).includes('model.json'));
  it('covers both DQ codes', () => expect(dqCodes.sort()).toEqual(['DQ_CHECK_INVALID', 'DQ_SCENARIO_UNSATISFIABLE']));
  it.each(dqCodes)('%s fixture produces exactly that code', (code) => {
    const at = new URL(`${code}/`, dir);
    const model = loadOk<ModelDoc>(read(new URL('model.json', at)), modelKind);
    const dq = loadOk<DqDoc>(read(new URL('input.json', at)), dqKind);
    const got = checkSatisfiable(model, dq, viewOf(model)).map(({ code, path, objectId }) => ({ code, path, objectId }));
    expect(got).toEqual(JSON.parse(read(new URL('expected.json', at))));
  });
});

describe('@stc/dq purity', () => {
  it('depends only on @stc/core and @stc/schema', () => {
    const pkg = JSON.parse(read(new URL('../package.json', import.meta.url)));
    expect(pkg.dependencies).toEqual({ '@stc/core': 'workspace:*', '@stc/schema': 'workspace:*' });
    const dist = new URL('../dist/', import.meta.url);
    for (const f of readdirSync(dist).filter((x) => x.endsWith('.js'))) {
      const specifiers = [...read(new URL(f, dist)).matchAll(/(?<![\w$.'"])(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      expect(specifiers.filter((s) => !s?.startsWith('./') && s !== '@stc/core' && s !== '@stc/schema'), f).toEqual([]);
    }
  });
});
