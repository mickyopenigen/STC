import { readdirSync, readFileSync } from 'node:fs';
import { applyOps, createRegistryView, load, modelKind, registryKind, serialize, type Clock } from '@stc/core';
import { validateDq, validateQuestionSet, type DqDoc, type ModelDoc, type OntologyDoc, type OntologyOp, type QuestionSet } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { answerHash, buildContext, ontologyKind, seed, validate } from '../src/index.js';

const models = new URL('../../../examples/retail-lending/models/', import.meta.url);
const fixture = (f: string): string => readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8');
const ok = <D>(r: { ok: true; doc: D } | { ok: false; errors: unknown }): D => {
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const reg = ok(load(readFileSync(new URL('registry.json', models), 'utf8'), registryKind));
const docs = new Map(reg.models.map((m) => [m.id, ok(load<ModelDoc>(readFileSync(new URL(m.path, models), 'utf8'), modelKind))]));
const view = createRegistryView(reg, docs);
const product = docs.get('product')!;
const clock: Clock = { now: () => '2026-12-17T09:00:00Z' };
const empty: OntologyDoc = { $schema: 'https://schemas.stc.invalid/ontology.schema.v1.json', formatVersion: '1.0' };

const seeded = (id: string): OntologyDoc => ok(applyOps(empty, seed(docs.get(id)!, view), ontologyKind, { clock }));
const apply = (doc: OntologyDoc, ops: OntologyOp[], ctx = { clock }) => applyOps(doc, ops, ontologyKind, ctx);
const prov = { source: 'agent' as const, env: 'dev' };

describe('seed', () => {
  it('matches the golden ontology for the example product model', () => {
    expectGolden(import.meta.url, 'product.ontology.json', serialize(seeded('product'), ontologyKind));
  });

  it('seeds every example model to a schema-valid, deterministic ontology', () => {
    for (const id of view.modelIds()) {
      const text = serialize(seeded(id), ontologyKind);
      expect(load(text, ontologyKind).ok, id).toBe(true);
      expect(serialize(seeded(id), ontologyKind)).toBe(text);
    }
  });
});

describe('ontology ops', () => {
  it('derives the id from the name, defaults status to proposed and stamps createdAt from the clock', () => {
    const r = apply(empty, [{ op: 'addTerm', name: 'Loan balance', provenance: prov }]);
    expect(r).toMatchObject({ ok: true, applied: [{ id: 'trm_loan_balance', status: 'proposed', provenance: { createdAt: '2026-12-17T09:00:00Z' } }] });
  });

  it('every op inverts exactly', () => {
    const base = seeded('product');
    const ops: OntologyOp[] = [
      { op: 'addTerm', name: 'Balance', provenance: prov },
      { op: 'addSynonym', term: 'trm_balance', text: 'Outstanding', provenance: prov },
      { op: 'addMetric', name: 'Total principal', object: 'obj_loan', aggregation: 'sum', measure: 'att_principal', provenance: prov },
      { op: 'addRule', name: 'Principal positive', object: 'obj_loan', expr: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }, provenance: prov },
      { op: 'addJoinPath', name: 'Loan to account', from: 'obj_loan', to: 'obj_account', via: ['rel_account_loans'], provenance: prov },
      { op: 'addExample', question: 'How many loans?', query: 'SELECT count(*) FROM loan', uses: ['obj_loan'], provenance: prov },
      { op: 'setStatus', id: 'cpt_loan', status: 'validated' },
      { op: 'removeAssertion', id: 'nrl_account_loans' },
    ];
    const r = apply(base, ops);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.applied.map((o) => ('id' in o ? o.id : ''))).toEqual(['trm_balance', 'syn_outstanding', 'mtr_total_principal', 'rul_principal_positive', 'jpt_loan_to_account', 'exm_how_many_loans', 'cpt_loan', 'nrl_account_loans']);
    const back = apply(r.doc, r.inverse);
    expect(back.ok && serialize(back.doc, ontologyKind)).toBe(serialize(base, ontologyKind));
  });

  it('rejects a taken id, an unknown target, a dangling internal ref and a missing clock, leaving nothing applied', () => {
    const base = seeded('product');
    const codes = (r: ReturnType<typeof apply>) => (r.ok ? [] : r.errors.map((e) => e.code));
    expect(codes(apply(base, [{ op: 'addConcept', id: 'cpt_loan', name: 'Loan', provenance: prov }]))).toEqual(['OP_ID_TAKEN']);
    expect(codes(apply(base, [{ op: 'setStatus', id: 'rul_missing', status: 'validated' }]))).toEqual(['OP_TARGET_NOT_FOUND']);
    expect(codes(apply(base, [{ op: 'addSynonym', term: 'trm_missing', text: 'X', provenance: prov }]))).toEqual(['REF_DANGLING']);
    expect(codes(apply(base, [{ op: 'removeAssertion', id: 'cpt_loan' }]))).toContain('REF_DANGLING');
    expect(codes(apply(base, [{ op: 'addTerm', name: 'X', provenance: prov }], {} as never))).toEqual(['SCHEMA_INVALID']);
  });
});

describe('validate (oracle)', () => {
  const ontology = ok(load(fixture('validate.ontology.json'), ontologyKind));
  const questions = JSON.parse(fixture('validate.questions.json')) as QuestionSet;
  expect(validateQuestionSet(questions)).toBe(true);
  const { ops, results } = validate(ontology, product, view, questions.questions);
  const status = new Map(results.map((r) => [r.id, r.status]));

  it.each([
    ['rul_principal_positive', 'proposed → validated: a correct rule whose evidence matches the oracle', 'validated'],
    ['rul_principal_below_1000', 'proposed → contested: a wrong rule whose evidence differs from the oracle', 'contested'],
    ['mtr_loan_count', 'contested → validated: evidence matched by question id', 'validated'],
    ['mtr_average_rate', 'validated → proposed: its question has no oracle answer', 'proposed'],
    ['trm_loan', 'proposed stays proposed: no evidence', 'proposed'],
    ['jpt_loan_account', 'proposed → contested: a model ref that does not resolve', 'contested'],
    ['cpt_loan', 'rejected stays rejected', 'rejected'],
  ])('%s: %s', (id, _why, expected) => {
    expect(status.get(id)).toBe(expected);
  });

  it('emits setStatus ops only for changes, and they apply', () => {
    expect(ops.map((o) => 'id' in o && o.id).sort()).toEqual(['jpt_loan_account', 'mtr_average_rate', 'mtr_loan_count', 'rul_principal_below_1000', 'rul_principal_positive']);
    const after = ok(apply(ontology, ops));
    expect(validate(after, product, view, questions.questions).ops).toEqual([]);
  });

  it('answerHash ignores column names and row order', () => {
    expect(answerHash({ columns: ['a'], rows: [[1], ['x']] })).toBe(answerHash({ columns: ['b'], rows: [['x'], [1]] }));
    expect(answerHash({ columns: ['a'], rows: [[1]] })).not.toBe(answerHash({ columns: ['a'], rows: [['1']] }));
  });
});

describe('buildContext', () => {
  const dq = JSON.parse(fixture('product.dq.json')) as DqDoc;
  expect(validateDq(dq)).toBe(true);
  const input = { registry: view, ontologies: new Map(view.modelIds().map((id) => [id, seeded(id)])), dq: new Map([['product', dq]]) };
  const text = (opts: Parameters<typeof buildContext>[1]) => JSON.stringify(buildContext(input, opts), null, 2) + '\n';

  it('is byte-stable for "total loan balance by currency"', () => {
    const out = text({ question: 'total loan balance by currency' });
    expect(text({ question: 'total loan balance by currency' })).toBe(out);
    expectGolden(import.meta.url, 'context.loan-balance-by-currency.json', out);
  });

  it('ranks the loan object, the currency attribute and VVL, their expectations and the join path', () => {
    const refs = buildContext(input, { question: 'total loan balance by currency' }).items.map((i) => i.ref);
    for (const r of ['product:obj_loan', 'product:att_currency', 'reference:vvl_currency', 'product:exp_account_currency_in_vvl', 'product:exp_loan_principal_not_null', 'product:jpt_account_loans', 'product:scn_large_loan']) {
      expect(refs).toContain(r);
    }
    expect(refs).not.toContain('customer:obj_address');
  });

  it('matches through a term synonym, skips rejected assertions and respects maxTokens', () => {
    const ont = ok(apply(input.ontologies.get('product')!, [
      { op: 'addSynonym', term: 'trm_principal', text: 'Balance', provenance: prov },
      { op: 'setStatus', id: 'trm_loan', status: 'rejected' },
    ]));
    const c = buildContext({ ...input, ontologies: new Map([['product', ont]]) }, { question: 'balance' });
    expect(c.items.map((i) => i.ref)).toEqual(expect.arrayContaining(['product:trm_principal', 'product:att_principal']));
    expect(buildContext({ ...input, ontologies: new Map([['product', ont]]) }, { question: 'loan' }).items.map((i) => i.ref)).not.toContain('product:trm_loan');
    const small = buildContext(input, { question: 'total loan balance by currency', maxTokens: 200 });
    expect(small.truncated).toBe(true);
    expect(small.tokens).toBeLessThanOrEqual(200);
  });

  it('returns the whole registry without a question', () => {
    expect(buildContext(input).items.length).toBeGreaterThan(buildContext(input, { question: 'loan' }).items.length);
  });
});

describe('purity', () => {
  it('declares only @stc/* runtime deps', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@stc/core', '@stc/schema']);
  });

  it('src imports only relative modules and @stc/core, @stc/dq, @stc/schema', () => {
    const src = new URL('../src/', import.meta.url);
    for (const f of readdirSync(src)) {
      const code = readFileSync(new URL(f, src), 'utf8');
      const specs = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]!);
      expect(specs.filter((s) => !s.startsWith('./') && !['@stc/core', '@stc/dq', '@stc/schema'].includes(s)), f).toEqual([]);
    }
  });
});
