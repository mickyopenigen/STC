import { readFileSync } from 'node:fs';
import { CODES, createRegistryView, load, modelKind, physicalize, registryKind } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { ddlDatabricks, type Artifact } from '../src/index.js';

const models = new URL('../../../examples/retail-lending/models/', import.meta.url);
const reg = load(readFileSync(new URL('registry.json', models), 'utf8'), registryKind);
if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
const docs = new Map(
  reg.doc.models.map((m): [string, ModelDoc] => {
    const r = load(readFileSync(new URL(m.path, models), 'utf8'), modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return [m.id, r.doc];
  }),
);
const view = createRegistryView(reg.doc, docs);
const golden = (dir: string, artifacts: Artifact[]): void => {
  for (const a of artifacts) expectGolden(import.meta.url, `${dir}/${a.path}`, a.content);
};

describe('ddl-databricks create mode', () => {
  it.each([...docs.keys()])('compiles the example model %s to the golden DDL', (id) => {
    const artifacts = ddlDatabricks.compile(docs.get(id)!, view, {});
    expect(artifacts.map((a) => a.path)).toEqual(['deploy.sql', ...docs.get(id)!.physical.map((t) => `tables/${t.id}.sql`)]);
    golden(id, artifacts);
    expect(ddlDatabricks.compile(docs.get(id)!, view, {})).toEqual(artifacts);
  });

  it('emits partitioning, clustering, properties, comments and CHECKs from params and the logical layer', () => {
    const m = structuredClone(docs.get('product')!);
    m.settings.targets = ['databricks'];
    const [account, loan] = [m.objects.find((o) => o.id === 'obj_account')!, m.objects.find((o) => o.id === 'obj_loan')!];
    account.physicalization = { pattern: '1:1', params: { clusterBy: ['att_opened_on'], tableProperties: [{ key: 'delta.enableChangeDataFeed', value: 'true' }] } };
    loan.physicalization = { pattern: '1:1', params: { partitionBy: ['att_product_type'] } };
    loan.description = "A loan's terms; path C:\\loans.";
    const principal = loan.attributes.find((a) => a.id === 'att_principal')!;
    Object.assign(principal, { description: 'Amount lent.', min: 0, max: 5000000 });
    Object.assign(loan.attributes.find((a) => a.id === 'att_maturity_date')!, { min: '2000-01-01' });
    const r = physicalize(m, view);
    expect(r.diagnostics).toEqual([]);
    m.physical = r.physical;
    golden('params', ddlDatabricks.compile(m, view, { catalog: 'lending', schema: 'products', checks: true }));
  });

  it('refuses cross-model references without a registry, on the alter base too', () => {
    const from = docs.get('customer')!;
    expect(ddlDatabricks.check!(docs.get('reference')!, undefined, { mode: 'alter', from }).map((d) => d.code)).toEqual(['REF_CROSS_UNCHECKED']);
  });

  it('refuses cross-model references without a registry', () => {
    expect(ddlDatabricks.check!(docs.get('product')!, view, { checks: true })).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, {})).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, { checks: true }).map((d) => [d.code, d.severity, d.path])).toEqual([
      ['REF_CROSS_UNCHECKED', 'error', '/objects/0/attributes/2/vvlRef'],
      ['REF_CROSS_UNCHECKED', 'error', '/objects/1/attributes/1/vvlRef'],
    ]);
    expect(ddlDatabricks.check!(docs.get('customer')!, undefined, {}).map((d) => d.path)).toEqual(['/physical/3/foreignKeys/1/references/table']);
  });
});

describe('ddl-databricks alter mode', () => {
  const product = docs.get('product')!;
  /** The product model after `edit` and a fresh physicalize. */
  const next = (edit: (m: ModelDoc) => void): ModelDoc => {
    const m = structuredClone(product);
    edit(m);
    const r = physicalize(m, view);
    expect(r.diagnostics).toEqual([]);
    m.physical = r.physical;
    return m;
  };
  const attr = (m: ModelDoc, id: string) => m.objects.flatMap((o) => o.attributes).find((a) => a.id === id)!;
  const loanOf = (m: ModelDoc) => m.objects.find((o) => o.id === 'obj_loan')!;
  const alter = (m: ModelDoc, extra: object = {}) => {
    const options = { mode: 'alter' as const, from: product, checks: true, ...extra };
    return { refusals: ddlDatabricks.check!(m, view, options), artifacts: ddlDatabricks.compile(m, view, options) };
  };

  it('emits only the ALTERs between two versions of the example model', () => {
    const m = next((m) => {
      const account = m.objects.find((o) => o.id === 'obj_account')!;
      account.description = 'A customer deposit or loan account.';
      account.physicalization = { pattern: '1:1', params: { clusterBy: ['att_opened_on'], tableProperties: [{ key: 'delta.enableTypeWidening', value: 'true' }] } };
      loanOf(m).attributes.push({ id: 'att_term_months', name: 'Term months', logicalType: 'integer', description: 'Agreed term.' });
      Object.assign(attr(m, 'att_opened_on'), { name: 'Opened date' });
      Object.assign(attr(m, 'att_principal'), { precision: 20, max: 5000000 });
      Object.assign(attr(m, 'att_maturity_date'), { nullable: false, description: 'Final repayment date.' });
    });
    const r = alter(m);
    expect(r.refusals).toEqual([]);
    expect(r.artifacts.map((a) => a.path)).toEqual(['alter.sql']);
    golden('alter', r.artifacts);
    expect(alter(m).artifacts).toEqual(r.artifacts);
  });

  it('emits no statements when nothing changed', () => {
    expect(alter(product).artifacts[0]!.content).toBe(
      "-- Generated by STC ddl-databricks 0.1.0 from model 'product', alter mode. Do not edit; change the model and recompile.\n",
    );
  });

  it('refuses drops, type narrowing and re-partitioning unless allowDestructive', () => {
    const dropped = next((m) => {
      loanOf(m).attributes = loanOf(m).attributes.filter((a) => a.id !== 'att_maturity_date');
    });
    expect(alter(dropped).refusals.map((d) => [d.code, d.severity, d.objectId, d.message])).toEqual([
      ['DDL_DESTRUCTIVE_CHANGE', 'error', 'col_loan__maturity_date', 'Column maturity_date of `main`.`product`.`loan` would be dropped.'],
    ]);

    const m = next((m) => {
      loanOf(m).physicalization = { pattern: '1:1', params: { partitionBy: ['att_product_type'] } };
      Object.assign(attr(m, 'att_opened_on'), { logicalType: 'string' });
      Object.assign(attr(m, 'att_interest_rate'), { scale: 2 });
    });
    expect(alter(m).refusals.map((d) => d.objectId)).toEqual(['tbl_loan', 'col_account__opened_on']);
    const allowed = alter(m, { allowDestructive: true });
    expect(allowed.refusals).toEqual([]);
    golden('alter-destructive', allowed.artifacts);
  });

  it('runs the DDL_DESTRUCTIVE_CHANGE catalogue fixture from core', () => {
    const at = new URL('../../core/test/fixtures/errors/DDL_DESTRUCTIVE_CHANGE/', import.meta.url);
    const doc = (f: string): ModelDoc => {
      const r = load(readFileSync(new URL(f, at), 'utf8'), modelKind);
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return r.doc;
    };
    const got = ddlDatabricks.check!(doc('input.json'), undefined, { mode: 'alter', from: doc('from.json') });
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual(JSON.parse(readFileSync(new URL('expected.json', at), 'utf8')));
    for (const d of got) expect(d.severity).toBe(CODES[d.code].severity);
  });
});

describe('ddl-databricks FKs that do not reference the primary key (#101)', () => {
  // Unity Catalog rejects an FK constraint onto non-PK columns, so the FK columns stay plain and a comment says why.
  const physical = (m: ModelDoc, codes: string[] = []): ModelDoc => {
    const r = physicalize(m, view);
    expect(r.diagnostics.map((d) => d.code).sort()).toEqual(codes);
    return { ...m, physical: r.physical };
  };
  const base = docs.get('product')!;
  // Surrogate-keyed, FK onto the surrogate key (the PK): the deployed version for alter.
  const product = physical({ ...base, settings: { ...base.settings, surrogateKey: { strategy: 'identity' } } });
  const businessKey = physical({ ...product, settings: { ...product.settings, fkReferences: 'businessKey' } });

  it('fkReferences businessKey onto a surrogate-keyed table: create omits the constraint', () => {
    const artifacts = ddlDatabricks.compile(businessKey, view, {});
    golden('fk-business-key', artifacts);
    expect(artifacts.map((a) => a.content).join('')).not.toContain('FOREIGN KEY');
  });

  it('alter drops the deployed constraint and never adds the omitted one', () => {
    // The FK column itself changes (account_sk -> account_number), which is destructive.
    const options = { mode: 'alter' as const, from: product, allowDestructive: true };
    expect(ddlDatabricks.check!(businessKey, view, options)).toEqual([]);
    golden('fk-business-key-alter', ddlDatabricks.compile(businessKey, view, options));
    expect(ddlDatabricks.compile(businessKey, view, { mode: 'alter', from: businessKey })[0]!.content).not.toContain('CONSTRAINT');
  });

  it('scd2 target without a surrogate key (PK = business key + valid-from): create omits the constraint', () => {
    const fx = load(readFileSync(new URL('../../core/test/fixtures/errors/SCD2_FK_BUSINESS_KEY/input.json', import.meta.url), 'utf8'), modelKind);
    if (!fx.ok) throw new Error(JSON.stringify(fx.errors));
    const m = physical({ ...fx.doc, settings: { surrogateKey: { strategy: 'none' } } }, ['SCD2_FK_BUSINESS_KEY', 'SCD2_NO_SURROGATE']);
    const artifacts = ddlDatabricks.compile(m, undefined, {});
    golden('fk-scd2-no-surrogate', artifacts);
    expect(artifacts.map((a) => a.content).join('')).not.toContain('FOREIGN KEY');
  });
});

describe('ddl-databricks with subtype patterns', () => {
  const party = (pattern: string): ModelDoc => {
    const r = load(readFileSync(new URL(`../../core/test/__golden__/physical.${pattern}.party.json`, import.meta.url), 'utf8'), modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.doc;
  };
  const [rollup, split] = [party('subtype.rollup'), party('subtype.split')];

  it('compiles rolled-up and split tables, including the discriminator and the subtype PK/FK', () => {
    const deploy = (m: ModelDoc): string => ddlDatabricks.compile(m, undefined, {})[0]!.content;
    expect(deploy(rollup)).toContain('`party_type` STRING NOT NULL');
    expect(deploy(split)).toContain('FOREIGN KEY (`party_number`) REFERENCES `main`.`party`.`party` (`party_number`)');
  });

  // D68 (#155): history under subtype patterns; FKs onto a versioned table's business key are omitted, not emitted.
  it.each(['subtype.rollup.history', 'subtype.split.history-supertype', 'subtype.split.history', 'subtype.split.history-business-key'])('compiles %s to the golden DDL', (name) => {
    golden(name, ddlDatabricks.compile(party(name), undefined, {}));
  });

  it('alters split -> split with history on both sides', () => {
    const options = { mode: 'alter' as const, from: split, allowDestructive: true };
    golden('subtype.split.history-alter', ddlDatabricks.compile(party('subtype.split.history'), undefined, options));
  });

  it('diffs rollup -> split in alter mode: refuses the dropped subtype columns, emits them when allowed', () => {
    const options = { mode: 'alter' as const, from: rollup };
    expect(ddlDatabricks.check!(split, undefined, options).map((d) => d.objectId)).toEqual([
      'col_party__birth_date',
      'col_party__branch_code',
      'col_party__discriminator',
      'col_party__registration_number',
    ]);
    expect(ddlDatabricks.compile(split, undefined, { ...options, allowDestructive: true })[0]!.content).toContain('CREATE TABLE `main`.`party`.`person`');
  });
});
