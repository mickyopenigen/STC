import { readFileSync } from 'node:fs';
import { CODES, createRegistryView, load, modelKind, physicalize, registryKind } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { ddlDatabricks, ddlForSelection, type Artifact } from '../src/index.js';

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
    expect(artifacts.map((a) => a.path)).toEqual(['deploy.sql', ...docs.get(id)!.physical.map((t) => `tables/${t.name}.sql`)]);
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
    expect(ddlDatabricks.check!(docs.get('reference')!, undefined, { mode: 'alter', from, checks: false }).map((d) => d.code)).toEqual(['REF_CROSS_UNCHECKED']);
  });

  it('refuses cross-model references without a registry', () => {
    expect(ddlDatabricks.check!(docs.get('product')!, view, { checks: true })).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, { checks: false })).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, {}).map((d) => [d.code, d.severity, d.path])).toEqual([
      ['REF_CROSS_UNCHECKED', 'error', '/objects/0/attributes/2/vvlRef'],
      ['REF_CROSS_UNCHECKED', 'error', '/objects/1/attributes/1/vvlRef'],
    ]);
    expect(ddlDatabricks.check!(docs.get('customer')!, undefined, { checks: false }).map((d) => d.path)).toEqual(['/physical/3/foreignKeys/1/references/table']);
  });
});

describe('SQL for the selected objects (#310)', () => {
  const party = (name: string): ModelDoc => {
    const r = load(readFileSync(new URL(`../../core/test/__golden__/physical.${name}.party.json`, import.meta.url), 'utf8'), modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.doc;
  };
  const sql = (m: ModelDoc, ...ids: string[]): string => ddlForSelection(m, view, ids)!.content;
  const created = (s: string): string[] => [...s.matchAll(/^CREATE TABLE \S+\.`(\w+)`/gm)].map((x) => x[1]!);
  const fks = (s: string): string[] => [...s.matchAll(/^(-- )?ALTER TABLE .* ADD CONSTRAINT `(\w+)` FOREIGN KEY/gm)].map((x) => (x[1] ?? '') + x[2]);
  const id = (m: ModelDoc, name: string): string => m.objects.find((o) => o.name === name)!.id;

  it('comments out a foreign key to a table that was not selected, in its place and with the reason', () => {
    const m = docs.get('product')!;
    golden('selection-one', [ddlForSelection(m, view, ['obj_loan'])!]);
    expect(created(sql(m, 'obj_loan'))).toEqual(['loan']);
    expect(fks(sql(m, 'obj_loan'))).toEqual(['-- loan_account_number_fk']);
  });

  it('the commented-out key is the one the whole model has, and removing the dashes gives it back', () => {
    const m = docs.get('product')!;
    const line = sql(m, 'obj_loan').split('\n').find((l) => l.startsWith('-- ALTER TABLE'))!;
    expect(ddlDatabricks.compile(m, view, {})[0]!.content.split('\n')).toContain(line.slice(3));
  });

  it('with every object selected, no key is commented out and the statements are those of deploy.sql', () => {
    const m = docs.get('product')!;
    const body = (s: string): string => s.slice(s.indexOf('CREATE TABLE'));
    expect(body(sql(m, 'obj_loan', 'obj_account'))).toBe(body(ddlDatabricks.compile(m, view, {})[0]!.content));
  });

  it('brings a link table along only when everything it links is selected, and says which were left out', () => {
    const m = docs.get('customer')!;
    golden('selection-links', [ddlForSelection(m, view, ['obj_customer', 'obj_address'])!]);
    expect(created(sql(m, 'obj_customer', 'obj_address'))).toEqual(['address', 'customer', 'customer_address']);
    expect(created(sql(m, 'obj_customer'))).toEqual(['customer']);
    expect(sql(m, 'obj_customer')).toContain('--   customer_address links ');
  });

  it('takes exactly the selected tables on the Physical layer; a key into another model is commented out', () => {
    const m = docs.get('customer')!;
    const holds = m.physical.find((t) => t.foreignKeys?.some((f) => f.references.table.includes(':')))!;
    golden('selection-physical', [ddlForSelection(m, view, [holds.id])!]);
    const two = m.physical.filter((t) => t.generatedBy.pattern !== 'bridge').map((t) => t.id);
    expect(created(sql(m, ...two))).toEqual(['address', 'customer']);
  });

  it('gives the shared table for a kind stored in it, and says what else that table stores', () => {
    const m = party('subtype.rollup.history');
    golden('selection-rollup', [ddlForSelection(m, view, [id(m, 'Person')])!]);
    expect(created(sql(m, id(m, 'Person'), id(m, 'Organization')))).toEqual(['party']);
  });

  it('gives a kind with its own table only that table, with the key to its parent commented out', () => {
    const m = party('subtype.split.tree');
    golden('selection-split', [ddlForSelection(m, view, [id(m, 'Person')])!]);
  });

  it('is undefined when nothing selected has a table, and names an object without one next to others', () => {
    const m = structuredClone(docs.get('product')!);
    m.objects.push({ ...m.objects[0]!, id: 'obj_idea', name: 'Idea\nDROP TABLE x', attributes: [] });
    expect(ddlForSelection(m, view, ['obj_idea', 'customer:obj_customer'])).toBeUndefined();
    expect(sql(m, 'obj_account', 'obj_idea')).toContain('\n-- Selected, but without a table: Idea DROP TABLE x.\n');
  });
});

describe('table file names (#222)', () => {
  const files = (...names: string[]): Artifact[] => {
    const m = structuredClone(docs.get('product')!);
    names.forEach((n, i) => (m.physical[i]!.name = n));
    return ddlDatabricks.compile(m, view, {}).slice(1);
  };

  it('follow the physical name; a rename keeps the order and the ID in the header', () => {
    const renamed = files('zebra');
    expect(renamed.map((a) => a.path)).toEqual(['tables/zebra.sql', 'tables/loan.sql']);
    expect(renamed[0]!.content.split('\n')[0]).toContain(', table tbl_account.');
  });

  it('are safe on Windows and never shared by two tables', () => {
    expect(files('a:b', 'a%3Ab').map((a) => a.path)).toEqual(['tables/a%3Ab.sql', 'tables/a%253Ab.sql']);
    expect(files('../x', 'con').map((a) => a.path)).toEqual(['tables/..%2Fx.sql', 'tables/%63on.sql']);
    expect(files('NUL.old', 'contract').map((a) => a.path)).toEqual(['tables/%4EUL.old.sql', 'tables/contract.sql']);
  });
});

describe('the model settings for the DDL (D74)', () => {
  const withDdl = (m: ModelDoc, ddl: ModelDoc['settings']['ddl']): ModelDoc => ({ ...m, settings: { ...m.settings, ddl } });
  const product = docs.get('product')!;
  const deploy = (m: ModelDoc, options: object = {}, v = view): string => ddlDatabricks.compile(m, v, options)[0]!.content;

  it('a flag wins over the model setting, which wins over the default', () => {
    expect(deploy(product)).toContain('CREATE TABLE `main`.`product`.`loan`');
    expect(deploy(product)).toContain('ADD CONSTRAINT `loan_product_type_ck` CHECK');
    const m = withDdl(product, { catalog: 'lending', schema: 'loans', checks: false });
    expect(deploy(m)).toContain('CREATE TABLE `lending`.`loans`.`loan`');
    expect(deploy(m)).not.toContain('CHECK (');
    expect(deploy(m, { catalog: 'dev', schema: 'try', checks: true })).toContain('ALTER TABLE `dev`.`try`.`loan` ADD CONSTRAINT `loan_product_type_ck` CHECK');
  });

  it("a cross-model FK names the other model's own catalog and schema; --catalog covers both", () => {
    const v = createRegistryView(reg.doc, new Map([...docs, ['product', withDdl(product, { catalog: 'lending', schema: 'loans' })]]));
    const customer = docs.get('customer')!;
    expect(deploy(customer, {}, v)).toContain('REFERENCES `lending`.`loans`.`account`');
    expect(deploy(customer, { catalog: 'dev', schema: 'crm' }, v)).toContain('REFERENCES `dev`.`loans`.`account`');
  });

  it('deploy.sql lists the model rules it does not enforce, only when there are any', () => {
    expect(deploy(product)).not.toContain('does not enforce');
    const m = structuredClone(product);
    const loan = m.objects.find((o) => o.id === 'obj_loan')!;
    const isLoan = { op: 'isNotNull' as const, arg: { op: 'attr' as const, attr: 'att_principal' } };
    Object.assign(loan.attributes.find((a) => a.id === 'att_principal')!, { min: 0, unique: true });
    Object.assign(loan.attributes.find((a) => a.id === 'att_product_type')!, { pattern: '^[A-Z_]+$' });
    loan.rules = [{ name: 'Principal is known', expr: isLoan as never }];
    const notes = (sql: string): string[] => sql.split('\n').filter((l) => l.startsWith('--   '));
    const always = ['--   loan.product_type: text pattern', '--   loan.principal: unique', '--   loan: rule "Principal is known"'];
    expect(notes(deploy(m)).sort()).toEqual([...always].sort());
    expect(notes(deploy(m, { checks: false }))).toEqual(
      expect.arrayContaining([
        ...always,
        '--   account.currency: code list (CHECK constraints are off)',
        '--   loan.product_type: code list (CHECK constraints are off)',
        '--   loan.principal: minimum or maximum (CHECK constraints are off)',
      ]),
    );
    golden('unenforced', ddlDatabricks.compile(m, view, { checks: false }).slice(0, 1));
  });

  it('an empty value list gives no CHECK and is listed instead', () => {
    const customer = structuredClone(docs.get('customer')!);
    customer.vvls.push({ id: 'vvl_empty', name: 'Empty', values: [] });
    const a = customer.objects.flatMap((o) => o.attributes).find((a) => a.id === 'att_country')!;
    a.vvlRef = 'vvl_empty';
    expect(deploy(customer)).not.toContain('IN ()');
    expect(deploy(customer)).toContain('--   address.country: code list (the list is empty)');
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
    // No new NOT NULL column and nothing dropped: the contract file only tightens maturity_date.
    expect(r.refusals.map((d) => [d.code, d.details])).toEqual([['ALTER_NEEDS_BACKFILL', { columns: [], tightened: [{ table: 'loan', column: 'maturity_date' }] }]]);
    expect(r.artifacts.map((a) => a.path)).toEqual(['alter.expand.sql', 'alter.contract.sql']);
    golden('alter', r.artifacts);
    expect(alter(m).artifacts).toEqual(r.artifacts);
  });

  it('a deployed version with FK columns last (before #223) alters to nothing: column order is not a change', () => {
    const last = (m: ModelDoc): ModelDoc => ({ ...m, physical: m.physical.map((t) => ({ ...t, columns: [...t.columns.filter((c) => c.role !== 'foreignKey'), ...t.columns.filter((c) => c.role === 'foreignKey')] })) });
    const from = last(product);
    expect(from.physical).not.toEqual(product.physical);
    const r = alter(product, { from });
    expect(r.refusals).toEqual([]);
    expect(r.artifacts.map((a) => a.content.split('\n').filter((l) => l && !l.startsWith('--')))).toEqual([[], []]);
  });

  it('a tableName pin (D71) renames the table in place: same tbl_ id, RENAME TO in expand, no table dropped or created', () => {
    const m = next((m) => void (loanOf(m).physicalization = { pattern: '1:1', params: { tableName: 'loan_contract' } }));
    const r = alter(m);
    expect(r.refusals).toEqual([]);
    expect(r.artifacts[0]!.content).toContain('ALTER TABLE `main`.`product`.`loan` RENAME TO `main`.`product`.`loan_contract`;');
    expect(r.artifacts.map((a) => a.content).join('')).not.toMatch(/(DROP|CREATE) TABLE/);
  });

  const statements = (artifacts: Artifact[]): string[][] => artifacts.map((a) => a.content.split('\n').filter((l) => /^(ALTER|DROP|CREATE)/.test(l)));

  it('drops changed CHECKs before any column change and adds them after every one, naming the table as it is at that point', () => {
    const m = next((m) => {
      loanOf(m).physicalization = { pattern: '1:1', params: { tableName: 'loan_contract' } };
      Object.assign(attr(m, 'att_product_type'), { name: 'Loan type' });
    });
    const [expand, contract] = statements(alter(m).artifacts);
    expect(expand![1]).toBe('ALTER TABLE `main`.`product`.`loan` DROP CONSTRAINT `loan_product_type_ck`;');
    expect(expand!.some((l) => l.includes('RENAME COLUMN `product_type` TO `loan_type`'))).toBe(true);
    expect(contract!.filter((l) => l.includes('CHECK'))).toEqual([
      "ALTER TABLE `main`.`product`.`loan_contract` ADD CONSTRAINT `loan_contract_loan_type_ck` CHECK (`loan_type` IN ('PERSONAL_LOAN', 'MORTGAGE', 'CAR_LOAN', 'OVERDRAFT'));",
    ]);
  });

  it('re-adds the CHECK of a column whose type widens, though its text is unchanged', () => {
    const from = next((m) => void Object.assign(attr(m, 'att_principal'), { min: 0 }));
    const m = next((m) => void Object.assign(attr(m, 'att_principal'), { min: 0, precision: 30 }));
    const [expand, contract] = statements(alter(m, { from }).artifacts);
    expect(expand![1]).toContain('DROP CONSTRAINT `loan_principal_ck`');
    expect(expand![2]).toContain('ALTER COLUMN `principal` TYPE DECIMAL(30,');
    expect(contract).toEqual([expect.stringContaining('ADD CONSTRAINT `loan_principal_ck` CHECK (`principal` >= 0)')]);
  });

  it('a deployed version from before 1.12 may or may not have CHECKs: drop IF EXISTS, then add; a saved setting settles it', () => {
    const [expand, contract] = statements(alter(product, { checks: undefined }).artifacts);
    expect(expand).toEqual(['account_currency_ck', 'loan_product_type_ck'].map((n) => `ALTER TABLE \`main\`.\`product\`.\`${n.split('_')[0]}\` DROP CONSTRAINT IF EXISTS \`${n}\`;`));
    expect(contract!.every((l) => l.includes('ADD CONSTRAINT')) && contract!.length).toBe(2);
    const saved = (checks: boolean): ModelDoc => ({ ...product, settings: { ...product.settings, ddl: { checks } } });
    expect(statements(alter(product, { checks: undefined, from: saved(true) }).artifacts)).toEqual([[], []]);
    expect(statements(alter(product, { checks: undefined, from: { ...product, formatVersion: '1.12' } }).artifacts)).toEqual([[], []]);
    expect(statements(alter(product, { checks: undefined, from: saved(false) }).artifacts)).toEqual([[], contract]);
    expect(statements(alter(saved(false), { checks: undefined, from: saved(true) }).artifacts)).toEqual([expand!.map((l) => l.replace('IF EXISTS ', '')), []]);
    expect(statements(alter(product, { checks: false }).artifacts)).toEqual([[], []]);
  });

  it('refuses a new catalog or schema as a move, unless the flags say where the tables already are', () => {
    const m: ModelDoc = { ...product, settings: { ...product.settings, ddl: { catalog: 'lending' } } };
    const r = alter(m);
    expect(r.refusals.map((d) => [d.code, d.objectId])).toEqual([
      ['DDL_DESTRUCTIVE_CHANGE', 'tbl_account'],
      ['DDL_DESTRUCTIVE_CHANGE', 'tbl_loan'],
      ['ALTER_NEEDS_BACKFILL', null],
    ]);
    expect(r.refusals[0]!.message).toContain('moves to `lending`.`product`.`account`');
    const [expand, contract] = statements(alter(m, { allowDestructive: true }).artifacts);
    expect(expand).toEqual([]);
    expect(contract!.slice(0, 2)).toEqual(['DROP TABLE `main`.`product`.`account`;', 'CREATE TABLE `lending`.`product`.`account` (']);
    const inPlace = alter(m, { catalog: 'lending' });
    expect(inPlace.refusals).toEqual([]);
    expect(statements(inPlace.artifacts)).toEqual([[], []]);
  });

  it('emits no statements when nothing changed, and still writes both files', () => {
    expect(alter(product).artifacts.map((a) => a.content)).toEqual([
      "-- Generated by STC ddl-databricks 0.1.0 from model 'product', alter mode, expand step: run first. Do not edit; change the model and recompile.\n",
      "-- Generated by STC ddl-databricks 0.1.0 from model 'product', alter mode, contract step: run after alter.expand.sql and your fill. Do not edit; change the model and recompile.\n",
    ]);
  });

  it('adds a new NOT NULL column nullable in expand, sets NOT NULL in contract and warns ALTER_NEEDS_BACKFILL (D69)', () => {
    const m = next((m) => {
      loanOf(m).attributes.push({ id: 'att_term_months', name: 'Term months', logicalType: 'integer', nullable: false });
    });
    const r = alter(m);
    expect(r.refusals.map(({ code, severity, message, details }) => ({ code, severity, message, details }))).toEqual([
      {
        code: 'ALTER_NEEDS_BACKFILL',
        severity: 'warning',
        message: 'Fill loan.term_months before running alter.contract.sql: it sets them NOT NULL, and existing rows have no value in them.',
        details: { columns: [{ table: 'loan', column: 'term_months' }] },
      },
    ]);
    const [expand, contract] = r.artifacts.map((a) => a.content);
    expect(expand).toContain('ALTER TABLE `main`.`product`.`loan` ADD COLUMN `term_months` INT;');
    expect(contract).toContain('ALTER TABLE `main`.`product`.`loan` ALTER COLUMN `term_months` SET NOT NULL;');
    // settings.diagnostics changes only the diagnostic, never the SQL.
    const level = (l: 'off' | 'error') => alter({ ...m, settings: { ...m.settings, diagnostics: { ALTER_NEEDS_BACKFILL: l } } });
    expect(level('off').refusals).toEqual([]);
    expect(level('error').refusals.map((d) => [d.code, d.severity])).toEqual([['ALTER_NEEDS_BACKFILL', 'error']]);
    for (const l of ['off', 'error'] as const) expect(level(l).artifacts).toEqual(r.artifacts);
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
    expect(alter(m).refusals.map((d) => d.objectId)).toEqual(['tbl_loan', 'col_account__opened_on', null]);
    const allowed = alter(m, { allowDestructive: true });
    expect(allowed.refusals.map((d) => d.code)).toEqual(['ALTER_NEEDS_BACKFILL']);
    golden('alter-destructive', allowed.artifacts);
  });

  it('re-adds a narrowed NOT NULL column in expand under a temporary name, and drops, renames and sets NOT NULL in contract (#170)', () => {
    const narrow = (newName?: string) =>
      next((m) => {
        Object.assign(attr(m, 'att_opened_on'), { logicalType: 'string', ...(newName ? { name: newName } : {}) });
      });
    const refused = alter(narrow());
    expect(refused.refusals.map((d) => [d.code, d.objectId])).toEqual([
      ['DDL_DESTRUCTIVE_CHANGE', 'col_account__opened_on'],
      ['ALTER_NEEDS_BACKFILL', null],
    ]);
    const r = alter(narrow(), { allowDestructive: true });
    expect(r.refusals.map((d) => [d.code, d.details])).toEqual([['ALTER_NEEDS_BACKFILL', { columns: [{ table: 'account', column: 'opened_on_new' }], replacements: [{ table: 'account', column: 'opened_on_new', replaces: [{ table: 'account', column: 'opened_on' }] }] }]]);
    const lines = (artifacts: Artifact[]) => artifacts.map((a) => a.content.split('\n').filter((l) => l.startsWith('ALTER') && !l.includes('SET TBLPROPERTIES')));
    const [expand, contract] = lines(r.artifacts);
    const t ='ALTER TABLE `main`.`product`.`account`';
    expect(expand).toEqual([`${t} ADD COLUMN \`opened_on_new\` STRING;`]);
    expect(contract).toEqual([`${t} DROP COLUMN \`opened_on\`;`, `${t} RENAME COLUMN \`opened_on_new\` TO \`opened_on\`;`, `${t} ALTER COLUMN \`opened_on\` SET NOT NULL;`]);

    // The temporary name fits maxLength and skips reserved words, case-insensitively; a nullable column is listed too, since its old values are dropped.
    const tight = alter(
      next((m) => {
        m.settings.namingStandard = { maxLength: 14, reservedWords: ['MATURITY_D_NEW'] };
        Object.assign(attr(m, 'att_maturity_date'), { logicalType: 'string' });
      }),
      { allowDestructive: true },
    );
    expect(tight.refusals.map((d) => d.details)).toEqual([{ columns: [], replacements: [{ table: 'loan', column: 'maturity_new2', replaces: [{ table: 'loan', column: 'maturity_date' }] }] }]);
    expect(lines(tight.artifacts)).toEqual([
      ['ALTER TABLE `main`.`product`.`loan` ADD COLUMN `maturity_new2` STRING;'],
      ['ALTER TABLE `main`.`product`.`loan` DROP COLUMN `maturity_date`;', 'ALTER TABLE `main`.`product`.`loan` RENAME COLUMN `maturity_new2` TO `maturity_date`;'],
    ]);
    // A rename with a free target name needs no temporary name: the old column keeps its own until contract.
    const renamed = alter(narrow('Opened text'), { allowDestructive: true });
    expect(lines(renamed.artifacts)).toEqual([
      [`${t} ADD COLUMN \`opened_text\` STRING;`],
      [`${t} DROP COLUMN \`opened_on\`;`, `${t} ALTER COLUMN \`opened_text\` SET NOT NULL;`],
    ]);
  });

  it.each(['DDL_DESTRUCTIVE_CHANGE', 'ALTER_NEEDS_BACKFILL'])('runs the %s catalogue fixture from core', (code) => {
    const at = new URL(`../../core/test/fixtures/errors/${code}/`, import.meta.url);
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

describe('ddl-databricks with composite, inherited keys (D75)', () => {
  const r = load(readFileSync(new URL('../../core/test/__golden__/physical.identifying.instalments.json', import.meta.url), 'utf8'), modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));

  it('emits one composite FK per relationship, and the comments and CHECKs of declared FK attributes', () => {
    const artifacts = ddlDatabricks.compile(r.doc, undefined, { checks: true });
    golden('identifying', artifacts);
    expect(artifacts[0]!.content).toContain('FOREIGN KEY (`charged_loan`, `charged_instalment`, `charge_no`) REFERENCES `main`.`instalments`.`charge` (`charged_loan`, `charged_instalment`, `charge_no`)');
  });

  it('altering a model physicalized before D75 adds only what the declared attributes had lost', () => {
    const before = structuredClone(r.doc);
    for (const c of before.physical.flatMap((t) => t.columns)) if (c.role === 'foreignKey') delete c.realizes;
    const options = { mode: 'alter' as const, from: before, checks: true };
    expect(ddlDatabricks.check!(r.doc, undefined, options)).toEqual([]);
    golden('identifying-alter', ddlDatabricks.compile(r.doc, undefined, options));
  });

  it('a self-reference that shares part of the key is a composite FK onto the same table (D61)', () => {
    const e = load(readFileSync(new URL('../../core/test/fixtures/physicalize/employee.model.json', import.meta.url), 'utf8'), modelKind);
    if (!e.ok) throw new Error(JSON.stringify(e.errors));
    const { physical, diagnostics } = physicalize(e.doc);
    expect(diagnostics).toEqual([]);
    const artifacts = ddlDatabricks.compile({ ...e.doc, physical }, undefined, {});
    golden('identifying-self', artifacts);
    expect(artifacts[0]!.content).toContain('FOREIGN KEY (`org_id`, `manager_no`) REFERENCES `main`.`employees`.`employee` (`org_id`, `employee_no`)');
  });
});

describe('ddl-databricks with shared and link-named FK columns (D75)', () => {
  // Payment belongs to a Loan and settles an Instalment, whose key holds the loan: both links use payment.loan_id.
  const r = load(readFileSync(new URL('../../core/test/fixtures/physicalize/payments.model.json', import.meta.url), 'utf8'), modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  type Rel = ModelDoc['relationships'][number];
  const build = (change: (rels: Rel[]) => Rel[]): ModelDoc => {
    const m = { ...r.doc, relationships: change(r.doc.relationships) };
    const { physical, diagnostics } = physicalize(m);
    expect(diagnostics).toEqual([]);
    return { ...m, physical };
  };
  const without = (id: string) => (rels: Rel[]) => rels.filter((x) => x.id !== id);
  const pinned = (x: Rel, name: string): Rel => ({ ...x, physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_loan_id', name }] } } });
  const refinanced = (id: string): Rel => ({ id, name: 'refinances', from: 'obj_loan', to: 'obj_payment', cardinality: '1:N' });
  const both = build((x) => x);
  const loanOnly = build(without('rel_instalment_payment'));
  const alter = (from: ModelDoc, to: ModelDoc, allowDestructive = false) => {
    const options = { mode: 'alter' as const, from, allowDestructive };
    return { refused: ddlDatabricks.check!(to, undefined, options).filter((d) => d.code === 'DDL_DESTRUCTIVE_CHANGE').map((d) => d.message), artifacts: ddlDatabricks.compile(to, undefined, options) };
  };
  const sql = (x: ReturnType<typeof alter>): string => x.artifacts.map((a) => a.content).join('\n');

  it('creates the shared column once, with an FK to each parent', () => {
    const artifacts = ddlDatabricks.compile(both, undefined, {});
    golden('shared', artifacts);
    expect(artifacts.find((a) => a.path.endsWith('tables/payment.sql'))!.content.match(/`loan_id` STRING/g)).toHaveLength(1);
  });

  it('names FKs over the same column after the tables they reference', () => {
    const m = structuredClone(both);
    const payment = m.physical.find((t) => t.name === 'payment')!;
    const [ofInstalment] = payment.foreignKeys!;
    ofInstalment!.columns = [ofInstalment!.columns[0]];
    ofInstalment!.references.columns = [ofInstalment!.references.columns[0]];
    const text = ddlDatabricks.compile(m, undefined, {}).map((a) => a.content).join('');
    expect(text).toContain('payment_loan_id_loan_fk');
    expect(text).toContain('payment_loan_id_instalment_fk');
  });

  it('adding or removing a link that shares the column leaves that column alone', () => {
    const added = alter(loanOnly, both);
    expect(added.refused).toEqual([]);
    golden('shared-alter-add', added.artifacts);
    expect(sql(added)).not.toMatch(/(ADD|DROP|RENAME) COLUMN `loan_id`/);
    for (const id of ['rel_instalment_payment', 'rel_loan_payment']) {
      const removed = alter(both, build(without(id)), true);
      expect(sql(removed)).not.toMatch(/(ADD|DROP|RENAME) COLUMN `loan_id`/);
    }
  });

  it.each(['rel_a_refinanced', 'rel_z_refinanced'])('a second link to the same parent refuses until the first column is pinned (%s)', (id) => {
    const second = alter(loanOnly, build((x) => [...without('rel_instalment_payment')(x), refinanced(id)]));
    expect(second.refused).toEqual(['Column loan_id of `main`.`payments`.`payment` would be dropped.']);
    const kept = build((x) => [...without('rel_instalment_payment')(x).map((y) => (y.id === 'rel_loan_payment' ? pinned(y, 'loan_id') : y)), refinanced(id)]);
    const once = alter(loanOnly, kept);
    expect(once.refused).toEqual([]);
    if (id === 'rel_a_refinanced') golden('second-link-alter', once.artifacts);
    expect(sql(once)).toContain('ADD COLUMN `refinances_loan_id` STRING');
    expect(sql(once)).not.toMatch(/(DROP|RENAME) COLUMN|`loan_id` (STRING|TO)/);
    // And back: only the second link's column goes.
    expect(alter(kept, loanOnly).refused).toEqual(['Column refinances_loan_id of `main`.`payments`.`payment` would be dropped.']);
  });

  it('a link from an object to itself adds its own column, and unpinning that name changes nothing (#267)', () => {
    const self: Rel = { id: 'rel_refinances', name: 'refinances', from: 'obj_loan', to: 'obj_loan', cardinality: '1:N' };
    const linked = build((x) => [...x, self]);
    const added = alter(both, linked);
    expect(added.refused).toEqual([]);
    expect(sql(added)).toContain('ADD COLUMN `refinances_loan_id` STRING');
    expect(sql(added)).not.toMatch(/(DROP|RENAME) COLUMN/);
    const unpinned = alter(build((x) => [...x, pinned(self, 'refinances_loan_id')]), linked);
    expect([unpinned.refused, sql(unpinned)]).toEqual([[], expect.not.stringMatching(/COLUMN|CONSTRAINT/)]);
  });

  it.each(['rel_a_refinanced', 'rel_z_refinanced'])('a pinned column stays itself when another link takes over its ID, instead of being renamed into that link (%s)', (id) => {
    const booked = (x: Rel[]): Rel[] => without('rel_instalment_payment')(x).map((y) => (y.id === 'rel_loan_payment' ? pinned(y, 'booked_loan_id') : y));
    const [one, two] = [build(booked), build((x) => [...booked(x), refinanced(id)])];
    const added = alter(one, two);
    expect(added.refused).toEqual([]);
    expect(sql(added)).toContain('ADD COLUMN `loan_id` STRING');
    expect(sql(added)).not.toMatch(/(DROP|RENAME) COLUMN|COLUMN `booked_loan_id`/);
    const removed = alter(two, one);
    expect(removed.refused).toEqual(['Column loan_id of `main`.`payments`.`payment` would be dropped.']);
    expect(sql(removed)).not.toMatch(/COLUMN `booked_loan_id`/);
  });
});

describe('ddl-databricks alter mode when a key column or its table changes (#286, #288, #294)', () => {
  const fixture = (path: string): ModelDoc => {
    const r = load(readFileSync(new URL(`../../core/test/fixtures/physicalize/${path}`, import.meta.url), 'utf8'), modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.doc;
  };
  const build = (m: ModelDoc, edit: (m: ModelDoc) => void = () => {}): ModelDoc => {
    const doc = structuredClone(m);
    edit(doc);
    const { physical, diagnostics } = physicalize(doc, view);
    expect(diagnostics).toEqual([]);
    return { ...doc, physical };
  };
  const surrogate = (strategy: 'identity' | 'uuid' | 'hash') => (m: ModelDoc) => void (m.settings.surrogateKey = { strategy });
  const retype = (...ids: string[]) => (m: ModelDoc): void => {
    const found = m.objects.flatMap((o) => o.attributes).filter((a) => ids.includes(a.id));
    expect(found).toHaveLength(ids.length);
    for (const a of found) a.logicalType = 'integer';
  };
  const compile = (from: ModelDoc, to: ModelDoc): Artifact[] => ddlDatabricks.compile(to, view, { mode: 'alter', from, allowDestructive: true, checks: true });
  /** Statements without the catalog and schema, in the order the files run. */
  const run = (artifacts: Artifact[]): string[] =>
    artifacts.flatMap((a) => a.content.replace(/^--.*$/gm, '').split(/;\n/)).map((l) => l.trim().replace(/`main`\.`\w+`\./g, '').replace(/`/g, '')).filter(Boolean);

  interface Key { table: string; name: string; own: string[]; parent?: string; theirs: string[] }
  /**
   * Runs the statements as the Databricks documentation describes them: RENAME COLUMN and DROP TABLE take the keys that
   * use the column or table with them, a missing constraint cannot be dropped, nor a primary key that is referenced.
   * A primary key column cannot become nullable (seen on a workspace).
   * What DROP COLUMN and RENAME TO do to keys is undocumented, so no key may be left on the column or table by then.
   */
  const execute = (lines: string[]) => {
    let keys: Key[] = [];
    const cols = new Map<string, Map<string, { type: string; nullable: boolean }>>();
    const dropped: string[] = [];
    const props = new Map<string, Map<string, string>>();
    const setProps = (table: string, list: string): void => {
      const own = props.get(table) ?? new Map<string, string>();
      for (const [, k, v] of list.toLowerCase().matchAll(/'([^']*)' = '([^']*)'/g)) own.set(k!, v!);
      props.set(table, own);
    };
    /** What a default table lacks (seen on a workspace, #293). */
    const needs = (l: string, table: string, key: string, value: string): void => expect(props.get(table)?.get(key.toLowerCase()), `${l}: ${key}`).toBe(value);
    const uses = (k: Key, table: string, column?: string): boolean =>
      (k.table === table && (!column || k.own.includes(column))) || (k.parent === table && (!column || k.theirs.includes(column)));
    const add = (table: string, name: string, body: string): void => {
      const m = /^(?:PRIMARY|FOREIGN) KEY \(([^)]*)\)(?: REFERENCES (\w+) \(([^)]*)\))?$/.exec(body)!;
      const [own, parent, theirs] = [m[1]!.split(', '), m[2], m[3]?.split(', ') ?? []];
      if (!parent) for (const c of own) expect(cols.get(table)!.get(c), `${name}: ${c} NOT NULL`).toMatchObject({ nullable: false });
      else {
        expect(keys.some((x) => x.table === parent && !x.parent && String(x.own) === String(theirs)), `${name}: the primary key it references exists`).toBe(true);
        expect(own.map((c) => cols.get(table)!.get(c)!.type)).toEqual(theirs.map((c) => cols.get(parent)!.get(c)!.type));
      }
      expect(keys.filter((k) => k.name === name), name).toEqual([]);
      keys.push({ table, name, own, theirs, ...(parent && { parent }) });
    };
    for (const l of lines) {
      let m: RegExpExecArray | null;
      if (/^COMMENT ON|CONSTRAINT \w+_ck\b|^ALTER TABLE \w+ ALTER COLUMN \w+ COMMENT /.test(l)) continue;
      if ((m = /^CREATE TABLE (\w+) \(\n([^]*?)\n\)/.exec(l))) {
        const body = m[2]!.split(',\n').map((x) => x.trim());
        setProps(m[1]!, /^TBLPROPERTIES .*$/m.exec(l)?.[0] ?? '');
        if (/TIMESTAMP_NTZ/.test(m[2]!)) setProps(m[1]!, "'delta.feature.timestampNtz' = 'supported'");
        cols.set(m[1]!, new Map(body.filter((x) => !x.startsWith('CONSTRAINT')).map((x) => [x.split(' ')[0]!, { type: x.split(' ')[1]!, nullable: !x.includes(' NOT NULL') }])));
        const pk = /^CONSTRAINT (\w+) (.*)$/.exec(body.at(-1)!)!;
        add(m[1]!, pk[1]!, pk[2]!);
        continue;
      }
      if ((m = /^DROP TABLE (\w+)$/.exec(l))) {
        expect(cols.delete(m[1]!), l).toBe(true);
        props.delete(m[1]!);
        keys = keys.filter((k) => !uses(k, m![1]!));
        continue;
      }
      const [, table, rest] = /^ALTER TABLE (\w+) (.*)$/.exec(l)! as unknown as [string, string, string];
      const own = cols.get(table)!;
      expect(own, `${l}: the table exists`).toBeDefined();
      if (/^(DROP|RENAME) COLUMN/.test(rest)) needs(l, table, 'delta.columnMapping.mode', 'name');
      if (/^ALTER COLUMN \w+ TYPE/.test(rest)) needs(l, table, 'delta.enableTypeWidening', 'true');
      if (/ TIMESTAMP_NTZ\b/.test(rest)) needs(l, table, 'delta.feature.timestampNtz', 'supported');
      if (rest.startsWith('SET TBLPROPERTIES')) setProps(table, rest);
      else if ((m = /^ALTER COLUMN (\w+) TYPE (\S+)$/.exec(rest))) own.get(m[1]!)!.type = m[2]!;
      else if ((m = /^DROP CONSTRAINT (\w+)$/.exec(rest))) {
        const key = keys.find((k) => k.table === table && k.name === m![1]);
        expect(key, `${l}: the constraint exists`).toBeDefined();
        if (!key!.parent) expect(keys.filter((k) => k.parent === table), l).toEqual([]);
        keys = keys.filter((k) => k !== key);
      } else if ((m = /^ADD CONSTRAINT (\w+) (.*)$/.exec(rest))) add(table, m[1]!, m[2]!);
      else if ((m = /^ADD COLUMN (\w+) (\S+)/.exec(rest))) own.set(m[1]!, { type: m[2]!, nullable: true });
      else if ((m = /^ALTER COLUMN (\w+) SET NOT NULL$/.exec(rest))) own.get(m[1]!)!.nullable = false;
      else if ((m = /^ALTER COLUMN (\w+) DROP NOT NULL$/.exec(rest))) {
        expect(keys.filter((k) => k.table === table && !k.parent && k.own.includes(m![1]!)), l).toEqual([]);
        own.get(m[1]!)!.nullable = true;
      }
      else if ((m = /^DROP COLUMN (\w+)$/.exec(rest))) {
        expect(keys.filter((k) => uses(k, table, m![1])), l).toEqual([]);
        expect(own.delete(m[1]!), l).toBe(true);
        dropped.push(`${table}.${m[1]}`);
      } else if ((m = /^RENAME COLUMN (\w+) TO (\w+)$/.exec(rest))) {
        expect([own.has(m[1]!), own.has(m[2]!)], l).toEqual([true, false]);
        own.set(m[2]!, own.get(m[1]!)!);
        own.delete(m[1]!);
        keys = keys.filter((k) => !uses(k, table, m![1]));
      } else if ((m = /^RENAME TO (\w+)$/.exec(rest))) {
        expect(keys.filter((k) => uses(k, table)), l).toEqual([]);
        cols.set(m[1]!, own);
        cols.delete(table);
        props.set(m[1]!, props.get(table)!);
        props.delete(table);
      } else throw new Error(`unexpected statement: ${l}`);
    }
    const tables = Object.fromEntries([...cols].map(([t, c]) => [t, Object.fromEntries(c)]));
    return {
      tables,
      keys: keys.map((k) => `${k.name}: ${k.table} (${k.own.join(', ')})${k.parent ? ` REFERENCES ${k.parent} (${k.theirs.join(', ')})` : ''}`).sort(),
      dropped: dropped.sort(),
    };
  };
  /** Deploys `from`, alters it to `to`, and expects the tables and keys a fresh deploy of `to` has. */
  const replay = (from: ModelDoc, to: ModelDoc): { artifacts: Artifact[]; keys: string[]; dropped: string[] } => {
    const deploy = (m: ModelDoc): string[] => run(ddlDatabricks.compile(m, view, { checks: true }).slice(0, 1));
    const artifacts = compile(from, to);
    const after = execute([...deploy(from), ...run(artifacts)]);
    const fresh = execute(deploy(to));
    expect([after.tables, after.keys]).toEqual([fresh.tables, fresh.keys]);
    return { artifacts, keys: after.keys, dropped: after.dropped };
  };

  const product = docs.get('product')!;
  const payments = fixture('payments.model.json');
  const self = (m: ModelDoc): void => void m.relationships.push({ id: 'rel_refinances', name: 'refinances', from: 'obj_loan', to: 'obj_loan', cardinality: '1:N' });

  it.each(['uuid', 'hash'] as const)('a Number surrogate key changed to %s, with the child foreign key column re-created too', (strategy) => {
    const from = build(product, surrogate('identity'));
    const { artifacts, dropped } = replay(from, build(product, surrogate(strategy)));
    expect(dropped).toEqual(['account.account_sk', 'loan.account_sk', 'loan.loan_sk']);
    if (strategy === 'uuid') golden('key-retype-surrogate', artifacts);
  });

  it('a business key that changes type', () => {
    const from = build(product);
    expect(replay(from, build(product, retype('att_account_number'))).dropped).toEqual(['account.account_number', 'loan.account_number']);
  });

  it('composite keys of which one column changes type', () => {
    const from = build(payments);
    const { keys, dropped } = replay(from, build(payments, retype('att_loan_id', 'att_instalment_loan_id')));
    expect(keys.some((k) => /_pk: \w+ \(\w+, \w+\)$/.test(k))).toBe(true);
    expect(dropped.length).toBeGreaterThan(1);
  });

  it('a self link', () => {
    const linked = (m: ModelDoc): void => (self(m), surrogate('identity')(m));
    const from = build(product, linked);
    const { artifacts, keys, dropped } = replay(from, build(from, surrogate('uuid')));
    expect(keys.some((k) => /: loan .*REFERENCES loan /.test(k))).toBe(true);
    expect(dropped).toContain('loan.loan_sk');
    golden('key-retype-self', artifacts);
  });

  it('a child table that is itself dropped and recreated gives up its foreign key before the primary key goes', () => {
    const to = build(product, (m) => {
      retype('att_account_number')(m);
      m.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: '1:1', params: { partitionBy: ['att_product_type'] } };
    });
    const [expand, contract] = replay(build(product), to).artifacts.map((a) => a.content);
    expect(expand).toContain('ALTER TABLE `main`.`product`.`loan` DROP CONSTRAINT `loan_account_number_fk`;');
    const at = ['DROP CONSTRAINT `account_pk`', 'DROP TABLE `main`.`product`.`loan`', 'ADD CONSTRAINT `account_pk`', 'ADD CONSTRAINT `loan_account_number_fk`'].map((s) => contract!.indexOf(s));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  const rename = (id: string, name: string) => (m: ModelDoc): void => void (m.objects.flatMap((o) => o.attributes).find((a) => a.id === id)!.name = name);
  const nullable = (id: string) => (m: ModelDoc): void => void (m.objects.flatMap((o) => o.attributes).find((a) => a.id === id)!.nullable = true);
  const table = (id: string, params: { tableName?: string; partitionBy?: string[] }) => (m: ModelDoc): void =>
    void (m.objects.find((o) => o.id === id)!.physicalization = { pattern: '1:1', params });
  const all = (...edits: ((m: ModelDoc) => void)[]) => (m: ModelDoc): void => edits.forEach((e) => e(m));
  const pinFk = (m: ModelDoc): void =>
    void (m.relationships.find((x) => x.from === 'obj_account' && x.to === 'obj_loan')!.physicalization = { params: { fkColumns: [{ end: 'from', attr: 'att_account_number', name: 'funding_account' }] } });

  it.each<[string, ModelDoc, (m: ModelDoc) => void, string?]>([
    ['a renamed primary key column with a child table', build(product), rename('att_account_number', 'Account ref'), 'key-rename'],
    ['a renamed foreign key column', build(product), pinFk],
    ['a renamed primary key column whose child column keeps its name', build(product, pinFk), rename('att_account_number', 'Account ref')],
    ['a table and its key column renamed together', build(product), all(table('obj_account', { tableName: 'current_account' }), rename('att_account_number', 'Account ref')), 'key-rename-table'],
    ['a renamed table whose key column changes type', build(product), all(table('obj_account', { tableName: 'current_account' }), retype('att_account_number'))],
    ['a composite key with one column renamed and another changing type', build(payments), all(rename('att_instalment_no', 'Sequence no'), retype('att_loan_id', 'att_instalment_loan_id'))],
    ['a self link whose key column is renamed', build(product, self), rename('att_loan_id', 'Loan ref')],
    ['a re-partitioned parent with an unchanged child', build(product), table('obj_account', { partitionBy: ['att_opened_on'] }), 'key-repartition'],
    ['a re-partitioned child whose parent key column is renamed', build(product), all(table('obj_loan', { partitionBy: ['att_product_type'] }), rename('att_account_number', 'Account ref'))],
    ['a re-partitioned parent and a renamed child', build(product), all(table('obj_account', { partitionBy: ['att_opened_on'] }), table('obj_loan', { tableName: 'loan_contract' }))],
    ['a business key that a surrogate key replaces and that becomes nullable', build(product), all(surrogate('uuid'), nullable('att_account_number')), 'key-nullable'],
    ['a business key that is replaced, renamed and becomes nullable', build(product), all(surrogate('uuid'), nullable('att_account_number'), rename('att_account_number', 'Account ref'))],
  ])('keeps the keys of %s', (_, from, edit, dir) => {
    const { artifacts, keys } = replay(from, build(from, edit));
    expect(keys.some((k) => k.includes('REFERENCES'))).toBe(true);
    if (dir) golden(dir, artifacts);
  });

  // The fill list names everything that takes over from what the contract file drops (#306).
  const change = (id: string, set: object) => (m: ModelDoc): void =>
    void Object.assign([...m.objects, ...m.relationships, ...m.objects.flatMap((o) => o.attributes)].find((x) => x.id === id)!, set);
  const history = (id: string) => change(id, { physicalization: { pattern: '1:1', history: 'scd2' } });
  const drop = (id: string) => (m: ModelDoc): void => m.objects.forEach((o) => void (o.attributes = o.attributes.filter((a) => a.id !== id)));
  const optional = (m: ModelDoc): void => m.relationships.forEach((r) => delete r.toOptional);
  const party = fixture('party.model.json');
  const kinds = (pattern: string) => change('obj_party', { physicalization: { pattern } });
  const instalments = fixture('instalments.model.json');
  const pinned = { physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_instalment_loan_id', name: 'settled_loan' }] } } };
  const name = (s: { table: string; column?: string }): string => (s.column ? `${s.table}.${s.column}` : s.table);

  it.each<[string, ModelDoc, (m: ModelDoc) => void, string[], string[]?, string?]>([
    ['history turned on for a parent with an optional link', build(product, optional), history('obj_account'), ['loan.account_sk < loan.account_number'], [], 'fill-history'],
    ['an optional column that changes type', build(product), change('att_maturity_date', { logicalType: 'string' }), ['loan.maturity_date_new < loan.maturity_date']],
    ['a link that becomes many-to-many', build(product, optional), change('rel_account_loans', { cardinality: 'M:N' }), ['account_loans < loan.account_number'], [], 'fill-bridge'],
    ['a link that goes back from many-to-many', build(product, change('rel_account_loans', { cardinality: 'M:N' })), change('rel_account_loans', { cardinality: '1:N' }), ['loan.account_number < account_loans.account_number, account_loans.loan_id']],
    ['a link that turns round', build(product), change('rel_account_loans', { from: 'obj_loan', to: 'obj_account' }), ['account.loan_id < loan.account_number']],
    ['a key that changes type, with an optional link', build(product, optional), retype('att_account_number'), ['account.account_number_new < account.account_number', 'loan.account_number_new < loan.account_number']],
    ['a hash key swapped in for a business key', build(product, optional), surrogate('hash'), ['loan.account_sk < loan.account_number']],
    ['a surrogate key that changes to uuid', build(product, all(optional, surrogate('identity'))), surrogate('uuid'), ['account.account_sk_new < account.account_sk', 'loan.loan_sk_new < loan.loan_sk', 'loan.account_sk_new < loan.account_sk']],
    ['a composite key that a surrogate key replaces', build(instalments), change('obj_charge', { physicalization: { pattern: '1:1', params: { surrogateKey: { strategy: 'hash' } } } }), ['waiver.charge_sk < waiver.charged_loan, waiver.charged_instalment, waiver.charge_no']],
    ['an identifying link whose key changes type', build(payments), retype('att_loan_id', 'att_instalment_loan_id'), ['instalment.loan_id_new < instalment.loan_id', 'loan.loan_id_new < loan.loan_id', 'payment.loan_id_new < payment.loan_id']],
    ['a link that becomes identifying', build(payments), (m) => void m.objects.find((o) => o.id === 'obj_payment')!.attributes.unshift({ id: 'att_payment_loan', name: 'Paid loan', logicalType: 'string', keyRole: 'primary', nullable: false, fkOf: { relationship: 'rel_loan_payment', attr: 'att_loan_id' } }), []],
    ['two links that come to share a column', build(payments, change('rel_instalment_payment', pinned)), change('rel_instalment_payment', { physicalization: undefined }), ['payment.loan_id < payment.settled_loan']],
    ["a second link that takes the shared column's name away", build(payments), (m) => void m.relationships.push({ id: 'rel_z', name: 'refinances', from: 'obj_loan', to: 'obj_payment', cardinality: '1:N' }), ['payment.is_settled_by_loan_id < payment.loan_id', 'payment.receives_loan_id < payment.loan_id']],
    ['kinds that move to tables of their own', build(party, kinds('subtype.rollup')), kinds('subtype.split'), ['organization < party.party_type, party.reg_no', 'person < party.branch_code, party.party_type, party.birth_date'], [], 'fill-split'],
    ['kinds that move into one table', build(party, kinds('subtype.split')), kinds('subtype.rollup'), ['party.branch_code < person.branch_code', 'party.party_type < organization, person', 'party.reg_no < organization.reg_no', 'party.birth_date < person.birth_date'], [], 'fill-rollup'],
    ['a dropped column that nothing replaces', build(product), drop('att_maturity_date'), [], ['loan.maturity_date']],
  ])('lists what to fill for %s', (_, from, edit, expected, gone = [], dir) => {
    const to = build(from, edit);
    const { artifacts, dropped } = replay(from, to);
    const [warning] = ddlDatabricks.check!(to, view, { mode: 'alter', from, allowDestructive: true });
    const list = (warning?.details?.replacements ?? []) as { table: string; column?: string; existing?: true; replaces: { table: string; column?: string }[] }[];
    expect(list.map((r) => `${name(r)} < ${r.replaces.map(name).join(', ')}`)).toEqual(expected);
    for (const r of list) expect(!!r.existing, name(r)).toBe(name(r) === 'payment.loan_id');
    // Every dropped column is a source in the list, or is gone for good.
    const sources = new Set(list.flatMap((r) => r.replaces.map(name)));
    expect(dropped.filter((c) => !sources.has(c))).toEqual(gone);
    if (dir) golden(dir, artifacts);
  });

  it('lists recreated tables and existing columns that become NOT NULL, in the contract header too, and nothing for a plain drop (#306)', () => {
    const from = build(product, change('att_maturity_date', { nullable: true }));
    const fill = (edit: (m: ModelDoc) => void) => {
      const to = build(from, edit);
      const [warning] = ddlDatabricks.check!(to, view, { mode: 'alter', from, allowDestructive: true });
      return { warning, header: compile(from, to)[1]!.content.split('\n\n')[0]!.split('\n').slice(1) };
    };
    const repartition = table('obj_loan', { partitionBy: ['att_product_type'] });
    const { warning, header } = fill(all(history('obj_account'), repartition));
    expect(warning!.details).toMatchObject({ recreated: [{ table: 'loan', replaces: [] }] });
    expect(warning!.details).not.toHaveProperty('replacements');
    expect(warning!.message).toContain('drops these tables and creates them again empty, so save their rows first and load them afterwards: table loan.');
    expect(header.slice(-2)).toEqual(['--   Save the rows of these tables, which this file drops and creates again empty, and load them afterwards:', '--     table loan']);

    const tight = fill(change('att_maturity_date', { nullable: false }));
    expect(tight.warning!.details).toEqual({ columns: [], tightened: [{ table: 'loan', column: 'maturity_date' }] });
    expect(tight.header).toEqual(['--', '-- Before you run this file:', '--   Give every row a value in these existing columns, or SET NOT NULL fails:', '--     loan.maturity_date']);

    expect(fill(drop('att_maturity_date'))).toEqual({ warning: undefined, header: [] });

    // A link that moves onto a recreated table: its old column is dropped by the same file, so its data is saved too.
    const turned = fill(all(change('rel_account_loans', { from: 'obj_loan', to: 'obj_account' }), table('obj_account', { partitionBy: ['att_opened_on'] })));
    expect(turned.warning!.details).toEqual({ columns: [], recreated: [{ table: 'account', replaces: [{ table: 'loan', column: 'account_number' }] }] });
    expect(turned.header.at(-1)).toBe('--     table account (also takes over from loan.account_number)');
  });

  // The table properties Delta needs (D83); replay() checks that each is on before the statement that needs it.
  const settings = (artifacts: Artifact[]): string[] => run(artifacts).filter((l) => l.includes('TBLPROPERTIES'));
  const [MAPPING, WIDENING, NTZ] = ["'delta.columnMapping.mode' = 'name'", "'delta.enableTypeWidening' = 'true'", "'delta.feature.timestampNtz' = 'supported'"];
  const loan = (m: ModelDoc) => m.objects.find((o) => o.id === 'obj_loan')!;
  const add = (logicalType: 'timestamp' | 'string', id = 'att_new') => (m: ModelDoc): void => void loan(m).attributes.push({ id, name: id, logicalType });
  const having = (...tableProperties: { key: string; value: string }[]) => change('obj_loan', { physicalization: { pattern: '1:1', params: { tableProperties } } });
  const mapping = (value: string) => having({ key: 'delta.columnMapping.mode', value });
  const widen = change('att_interest_rate', { precision: 30 });
  const quote = (m: ModelDoc): void =>
    void m.objects.push({ id: 'obj_quote', name: 'Quote', layers: ['conceptual', 'logical'], attributes: [{ id: 'att_quote_id', name: 'Quote ID', logicalType: 'string', keyRole: 'primary', nullable: false }, { id: 'att_quoted_at', name: 'Quoted at', logicalType: 'timestamp' }] });

  it.each<[string, (m: ModelDoc) => void, string[], string?]>([
    ['a renamed column', rename('att_principal', 'Amount borrowed'), [MAPPING]],
    ['only a dropped column', drop('att_maturity_date'), [MAPPING], 'settings-drop'],
    ['a column that changes type', change('att_maturity_date', { logicalType: 'string' }), [MAPPING]],
    ['a widened column', widen, [WIDENING]],
    ['a new timestamp column', add('timestamp'), [NTZ]],
    ['a date widened to a timestamp', change('att_maturity_date', { logicalType: 'timestamp' }), [WIDENING, NTZ]],
    ['a column re-created as a timestamp', change('att_product_type', { logicalType: 'timestamp', vvlRef: undefined }), [MAPPING, NTZ]],
    ['all of them on a table that is renamed too', all(table('obj_loan', { tableName: 'loan_contract' }), rename('att_principal', 'Amount borrowed'), widen, drop('att_maturity_date'), add('timestamp')), [MAPPING, WIDENING, NTZ], 'settings-all'],
    ['a new column of another type', add('string'), []],
    ['a table that is only renamed', table('obj_loan', { tableName: 'loan_contract' }), []],
    ['a table that is dropped and recreated', all(table('obj_loan', { partitionBy: ['att_product_type'] }), drop('att_maturity_date'), add('timestamp')), []],
    ['a new table with a timestamp', quote, []],
  ])('turns on only the table settings needed for %s', (_, edit, expected, dir) => {
    const { artifacts } = replay(build(product), build(product, edit));
    expect(settings(artifacts)).toEqual(expected.length ? [`ALTER TABLE loan SET TBLPROPERTIES (${expected.join(', ')})`] : []);
    expect(artifacts[0]!.content.includes('older readers')).toBe(expected.length > 0);
    // First of all, so a table that refuses them still has its keys.
    if (expected.length) expect(run(artifacts)[0]).toBe(settings(artifacts)[0]);
    if (dir) golden(dir, artifacts);
  });

  it('a table that already has a TIMESTAMP_NTZ column needs no setting for another', () => {
    const from = build(product, add('timestamp'));
    expect(settings(replay(from, build(from, add('timestamp', 'att_more'))).artifacts)).toEqual([]);
  });

  it('leaves a setting the model has, sets one the model adds only once, and never unsets one the change needs', () => {
    const gone = drop('att_maturity_date');
    const between = (a: (m: ModelDoc) => void, b: (m: ModelDoc) => void): string[] => settings(replay(build(product, a), build(product, all(b, gone))).artifacts);
    const [byName, none, off, set] = [mapping('name'), having(), mapping('none'), `ALTER TABLE loan SET TBLPROPERTIES (${MAPPING})`];
    const shouted = having({ key: 'DELTA.COLUMNMAPPING.MODE', value: 'NAME' });
    expect(between(byName, byName)).toEqual([]);
    expect(between(shouted, shouted)).toEqual([]);
    expect(between(none, byName)).toEqual([set]);
    expect(between(byName, none)).toEqual([]);
    expect(between(off, none)).toEqual([set]);
    // The model's other properties keep their own statement.
    expect(between(byName, having({ key: 'delta.enableChangeDataFeed', value: 'true' }))).toEqual(["ALTER TABLE loan SET TBLPROPERTIES ('delta.enableChangeDataFeed' = 'true')"]);
    // `id` mapping renames and drops as well, and cannot become `name`.
    const byId = build(product, mapping('id'));
    expect(settings(compile(byId, build(byId, gone)))).toEqual([]);
    // The next alter sees no difference, though the live table now has a setting the model does not mention.
    expect(run(compile(build(product, gone), build(product, gone)))).toEqual([]);
  });

  it('refuses a change that a table property in the model rules out, also with allowDestructive (D83)', () => {
    const check = (edit: (m: ModelDoc) => void) => ddlDatabricks.check!(build(product, edit), view, { mode: 'alter', from: build(product), allowDestructive: true, checks: true });
    expect(check(all(mapping('none'), drop('att_maturity_date')))).toEqual([
      {
        code: 'PHYS_PARAM_INVALID',
        severity: 'error',
        path: '/physical',
        objectId: 'tbl_loan',
        message: 'Table `main`.`product`.`loan` has the table property delta.columnMapping.mode = none, but this change needs it to be name.',
        hint: 'Remove delta.columnMapping.mode from the table properties, or set it to name. Older readers may then no longer be able to read the table.',
      },
    ]);
    expect(check(all(having({ key: 'delta.enableTypeWidening', value: 'false' }), widen)).map((d) => d.code)).toEqual(['PHYS_PARAM_INVALID']);
    expect(check(mapping('none'))).toEqual([]);
  });

  it.each<[string, (m: ModelDoc) => void]>([
    ['as the only change', () => {}],
    ['together with a rename', rename('att_principal', 'Amount borrowed')],
  ])('refuses column mapping switched to id, or from id to name, on an existing table, %s (D83)', (_, edit) => {
    const to = build(product, all(mapping('id'), edit));
    const check = (from: ModelDoc) => ddlDatabricks.check!(to, view, { mode: 'alter', from, allowDestructive: true, checks: true });
    const refused = {
      code: 'PHYS_PARAM_INVALID',
      severity: 'error',
      path: '/physical',
      objectId: 'tbl_loan',
      message: 'Table `main`.`product`.`loan` has the table property delta.columnMapping.mode = id, but Databricks cannot switch an existing table to id.',
      hint: 'Set delta.columnMapping.mode to name, or remove it from the table properties.',
    };
    expect(check(build(product))).toEqual([refused]);
    expect(check(build(product, mapping('name')))).toEqual([refused]);
    const byName = build(product, all(having({ key: 'delta.columnmapping.mode', value: 'NAME' }), edit));
    expect(ddlDatabricks.check!(byName, view, { mode: 'alter', from: build(product, mapping('ID')), allowDestructive: true, checks: true })).toEqual([
      {
        ...refused,
        message: 'Table `main`.`product`.`loan` has the table property delta.columnMapping.mode = NAME, but Databricks cannot switch an existing table from id to name.',
        hint: 'Set delta.columnMapping.mode back to id, which also allows renames and drops.',
      },
    ]);
    // Fine when it was already id, and for a table that is created or recreated.
    expect(check(build(product, mapping('id')))).toEqual([]);
    const unpartitioned = build(product, table('obj_loan', { partitionBy: ['att_product_type'] }));
    expect(check(unpartitioned).map((d) => d.code)).toEqual(['ALTER_NEEDS_BACKFILL']);
    expect(check({ ...product, physical: product.physical.filter((t) => t.id !== 'tbl_loan') })).toEqual([]);
  });

  it('a re-created column that is in no key leaves the keys alone', () => {
    const from = build(product);
    expect(run(compile(from, build(product, (m) => void (m.objects.flatMap((o) => o.attributes).find((a) => a.id === 'att_opened_on')!.logicalType = 'string')))).join('\n')).not.toContain('CONSTRAINT');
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

  it('a deployed Number key changed to Hash is altered exactly like one changed to UUID (D81)', () => {
    const run = (strategy: 'uuid' | 'hash') => {
      const to = physical({ ...base, settings: { ...base.settings, surrogateKey: { strategy } } });
      const options = { mode: 'alter' as const, from: product, allowDestructive: true };
      return { to, refused: ddlDatabricks.check!(to, view, { ...options, allowDestructive: false }), sql: ddlDatabricks.compile(to, view, options).map((a) => a.content) };
    };
    const [uuid, hash] = [run('uuid'), run('hash')];
    expect(hash.refused.map((d) => d.code)).toContain('DDL_DESTRUCTIVE_CHANGE');
    expect(hash.refused).toEqual(uuid.refused);
    expect(hash.sql).toEqual(uuid.sql);
    // UUID to Hash: both are STRING, so the tables stay as they are.
    expect(ddlDatabricks.compile(hash.to, view, { mode: 'alter', from: uuid.to, checks: true }).map((a) => a.content).join('')).not.toMatch(/^ALTER/m);
  });

  it('alter drops the deployed constraint and never adds the omitted one', () => {
    // The FK column itself changes (account_sk -> account_number), which is destructive.
    const options = { mode: 'alter' as const, from: product, allowDestructive: true };
    expect(ddlDatabricks.check!(businessKey, view, options).map((d) => d.details)).toEqual([
      { columns: [], replacements: [{ table: 'loan', column: 'account_number', replaces: [{ table: 'loan', column: 'account_sk' }] }] },
    ]);
    golden('fk-business-key-alter', ddlDatabricks.compile(businessKey, view, options));
    expect(ddlDatabricks.compile(businessKey, view, { mode: 'alter', from: businessKey, checks: true }).map((a) => a.content).join('')).not.toContain('CONSTRAINT');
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

  // D70 (#180): kinds of kinds. Each split table links to its direct parent; a versioned middle kind is keyed per
  // version, so the link from its kinds onto the entity key is recorded in physical but omitted from SQL (#101).
  it.each(['subtype.rollup.tree', 'subtype.split.tree', 'subtype.split.tree.history-middle'])('compiles %s to the golden DDL', (name) => {
    golden(name, ddlDatabricks.compile(party(name), undefined, {}));
  });

  it('a kind of a versioned middle kind keeps its SQL FK only to a primary key', () => {
    const sql = ddlDatabricks.compile(party('subtype.split.tree.history-middle'), undefined, {})[0]!.content;
    const company = sql.slice(sql.indexOf('CREATE TABLE `main`.`party`.`company`'));
    expect(company.slice(0, company.indexOf(';'))).not.toContain('FOREIGN KEY');
    expect(sql).toContain('FOREIGN KEY (`party_number`) REFERENCES `main`.`party`.`party` (`party_number`)');
  });

  it('alters split -> split with history on both sides', () => {
    const options = { mode: 'alter' as const, from: split, allowDestructive: true };
    const m = party('subtype.split.history');
    golden('subtype.split.history-alter', ddlDatabricks.compile(m, undefined, options));
    const [backfill] = ddlDatabricks.check!(m, undefined, options);
    expect(backfill?.details).toEqual({
      columns: [
        { table: 'loan_application', column: 'person_sk' },
        { table: 'party', column: 'is_current' },
        { table: 'party', column: 'party_sk' },
        { table: 'party', column: 'valid_from' },
        { table: 'person', column: 'is_current' },
        { table: 'person', column: 'person_sk' },
        { table: 'person', column: 'valid_from' },
      ],
      replacements: [{ table: 'loan_application', column: 'person_sk', replaces: [{ table: 'loan_application', column: 'party_number' }] }],
    });
  });

  it('diffs rollup -> split in alter mode: refuses the dropped subtype columns, emits them when allowed', () => {
    const options = { mode: 'alter' as const, from: rollup };
    expect(ddlDatabricks.check!(split, undefined, options).map((d) => d.objectId)).toEqual([
      'col_party__birth_date',
      'col_party__branch_code',
      'col_party__discriminator',
      'col_party__registration_number',
      null,
    ]);
    expect(ddlDatabricks.compile(split, undefined, { ...options, allowDestructive: true })[0]!.content).toContain('CREATE TABLE `main`.`party`.`person`');
  });
});
