// #150: physicalization params as a form driven by the schema metadata. Each control emits one setPhysicalization
// that core accepts, "Default" unsets, only params the pattern uses are offered (a set ignored one stays, with the
// same PHYS_PARAM_IGNORED core reports), and Advanced (JSON) edits the same value.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { applyText, physicalize } from '@stc/core';
import type { ModelDoc, ModelObject, ModelOpBatch, ObjectPhysicalization } from '@stc/schema';
import { objectParams as schemaObjectParams, relationshipParams as schemaRelationshipParams } from '@stc/schema/params';
import { attributeFields, objectFields, objectParams, relationshipFields, relationshipParams, type ParamMeta } from '../src/view/fields.js';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
import { setPhysicalization } from '../src/edit/ops.js';
import { plainText } from '../src/view/problems.js';
import { exampleModels, exampleModel } from './examples.js';

afterEach(cleanup);

function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}

/** The panel for one element; `op()` takes the one batch posted since the last call and checks core applies it. */
function panel(doc: ModelDoc, kind: 'object' | 'relationship', id: string) {
  const posted: ModelOpBatch[] = [];
  const ui = (d: ModelDoc) => <PropertiesPanel doc={d} selection={{ kind, id }} select={() => {}} emit={(ops) => void posted.push(ops)} />;
  const { rerender } = render(ui(doc));
  const op = (): ModelOpBatch => {
    expect(posted).toHaveLength(1);
    const ops = posted.pop()!;
    doc = apply(doc, ops);
    return ops;
  };
  /** Applies the last batch and shows the result, as the host's next state message would. */
  const commit = () => (op(), rerender(ui(doc)));
  return { posted, op, commit };
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const type = (label: string, value: string) => {
  fireEvent.change(field(label), { target: { value } });
  fireEvent.blur(field(label));
};
const choose = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const warnings = () => [...document.querySelectorAll('.stc-field-warning')].map((e) => e.textContent!);

const product = exampleModel('product');
// Loan keeping history (D68), so every object param applies.
const scd2Loan = apply(product, setPhysicalization('obj_loan', { pattern: '1:1', history: 'scd2' }));
const loanParams = (params: ObjectPhysicalization['params']) => setPhysicalization('obj_loan', { pattern: '1:1', history: 'scd2', ...(params ? { params } : {}) });

describe('help text (#207)', () => {
  const every = (m: Record<string, ParamMeta>, at: string): [string, string][] => Object.entries(m).flatMap(([k, p]) => [[`${at}.${k}`, p.description] as [string, string], ...every(p.fields ?? {}, `${at}.${k}`)]);

  it('gives every param and sub-field of the schema its own help', () => {
    const own = [...every(objectParams, 'object'), ...every(relationshipParams, 'relationship')];
    const schema = new Map([...every(schemaObjectParams, 'object'), ...every(schemaRelationshipParams, 'relationship')]);
    expect(own.map(([k]) => k)).toEqual([...schema.keys()]);
    for (const [k, help] of own) {
      expect(help, k).not.toBe('');
      expect(help, k).not.toBe(schema.get(k));
    }
  });

  it('has no decision numbers, format versions, setting keys or pattern names', () => {
    const fields = [...objectFields([]), ...attributeFields([]), ...relationshipFields([])].flatMap((f) => (f.help ? [f.help] : []));
    for (const help of [...fields, ...[...every(objectParams, ''), ...every(relationshipParams, '')].map(([, h]) => h)])
      expect(help).not.toMatch(/\bD\d+|formatVersion|settings\.|subtype\.|TBLPROPERTIES/);
  });
});

describe('relationship params', () => {
  it('Foreign key points to: Business key, with the resulting columns; Default unsets it', () => {
    const p = panel(product, 'relationship', 'rel_account_loans');
    expect([...(field('Foreign key points to') as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      'Default (model setting)',
      'Surrogate key',
      'Business key (join with date filters on versioned tables)',
    ]);
    expect(screen.getByText('Result: loan.account_number → account.account_number')).toBeTruthy();
    expect(screen.getByText(relationshipParams.fkReferences.description)).toBeTruthy();
    choose('Foreign key points to', 'businessKey');
    p.commit();
    choose('Foreign key points to', '');
    expect(p.op()).toEqual(setPhysicalization('rel_account_loans', null));
  });

  it('FK column names pin one column per referenced key column', () => {
    const p = panel(product, 'relationship', 'rel_account_loans');
    type('Column referencing account.account_number', 'acct_no');
    p.commit();
    expect(screen.getByText('Result: loan.acct_no → account.account_number')).toBeTruthy();
    type('Column referencing account.account_number', '');
    expect(p.op()).toEqual(setPhysicalization('rel_account_loans', null));
  });

  it('link table name and audit columns only for a link table (M:N or bridge)', () => {
    panel(product, 'relationship', 'rel_account_loans');
    expect(screen.queryByLabelText('Link table name')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Audit columns' })).toBeNull();
    cleanup();
    const p = panel(exampleModel('customer'), 'relationship', 'rel_customer_address');
    type('Link table name', 'cust_addr');
    expect(p.op()).toEqual(setPhysicalization('rel_customer_address', { pattern: 'bridge', params: { tableName: 'cust_addr' } }));
  });
});

describe('object params', () => {
  it.each<[string, (p: ReturnType<typeof panel>) => void, ObjectPhysicalization['params']]>([
    ['surrogate key kind', () => choose('Key kind', 'uuid'), { surrogateKey: { strategy: 'uuid' } }],
    ['surrogate key kind hash', () => choose('Key kind', 'hash'), { surrogateKey: { strategy: 'hash' } }],
    ['history column', () => type('Valid from column', 'start_at'), { scd2: { validFrom: 'start_at' } }],
    ['partition picker', () => fireEvent.click(within(screen.getByRole('group', { name: 'Partition by' })).getByLabelText('Maturity date')), { partitionBy: ['att_maturity_date'] }],
    ['cluster picker', () => fireEvent.click(within(screen.getByRole('group', { name: 'Cluster by' })).getByLabelText('Loan id')), { clusterBy: ['att_loan_id'] }],
    [
      'audit column, added once name and type are set',
      (p) => {
        type('Audit columns, new row: Column name', 'load_ts');
        expect(p.posted).toEqual([]);
        choose('Audit columns, new row: Column type', 'timestamp');
      },
      { auditColumns: [{ name: 'load_ts', logicalType: 'timestamp' }] },
    ],
    [
      'table property',
      () => {
        type('Table properties, new row: Property name', 'delta.appendOnly');
        type('Table properties, new row: Property value', 'true');
      },
      { tableProperties: [{ key: 'delta.appendOnly', value: 'true' }] },
    ],
    [
      'column override',
      () => {
        choose('Column overrides, new row: Attribute to override', 'att_loan_id');
        type('Column overrides, new row: Column name', 'loan_no');
      },
      { columns: [{ attr: 'att_loan_id', physicalName: 'loan_no' }] },
    ],
  ])('%s', (_name, act, params) => {
    const p = panel(scd2Loan, 'object', 'obj_loan');
    act(p);
    expect(p.op()).toEqual(loanParams(params));
  });

  it('names the surrogate key kinds by what the column holds, and says the load fills it (#269)', () => {
    panel(scd2Loan, 'object', 'obj_loan');
    const options = [...(screen.getByLabelText('Key kind') as HTMLSelectElement).options].map((o) => o.text);
    expect(options.slice(1)).toEqual(['Number', 'UUID', 'Hash', 'None']);
    expect(screen.getByRole('group', { name: 'Surrogate key' }).textContent).toContain('STC creates the column; your load fills it.');
    expect(screen.getByRole('group', { name: 'Surrogate key' }).textContent).toContain('a hash must cover the business key plus the version start');
  });

  it('sets a surrogate key without a pattern being chosen first, in one batch (#313)', () => {
    const p = panel(product, 'object', 'obj_account');
    expect(product.objects.find((o) => o.id === 'obj_account')!.physicalization).toBeUndefined();
    choose('Key kind', 'identity');
    expect(p.op()).toEqual(setPhysicalization('obj_account', { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } }));
  });

  it('surrogate key column name, then Default unsets the whole surrogate key', () => {
    const p = panel(apply(scd2Loan, loanParams({ surrogateKey: { strategy: 'uuid' } })), 'object', 'obj_loan');
    type('Column name', 'loan_key');
    p.commit();
    choose('Key kind', '');
    expect(p.op()).toEqual(loanParams(undefined));
  });

  it('a list row is edited in place and removed; removing the last unsets the param', () => {
    const p = panel(apply(scd2Loan, loanParams({ auditColumns: [{ name: 'load_ts', logicalType: 'timestamp' }] })), 'object', 'obj_loan');
    type('Audit columns, row 1: Column name', 'loaded_at');
    p.commit();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Audit columns row 1' }));
    expect(p.op()).toEqual(loanParams(undefined));
  });
});

describe('only the params the pattern uses', () => {
  const allFor = (o: ModelObject): NonNullable<ObjectPhysicalization['params']> => ({
    surrogateKey: { strategy: 'identity' },
    scd2: { validFrom: 'vf' },
    auditColumns: [{ name: 'load_ts', logicalType: 'timestamp' }],
    partitionBy: [o.attributes[1]!.id],
    clusterBy: [o.attributes[0]!.id],
    tableProperties: [{ key: 'k', value: 'v' }],
    columns: [{ attr: o.attributes[0]!.id, physicalName: 'pinned' }],
    discriminatorColumn: 'kind',
    tableName: 'pinned_table',
  });
  const every = (doc: ModelDoc, id: string, pattern: ObjectPhysicalization['pattern'], history?: 'scd2') =>
    setPhysicalization(id, { pattern, ...(history ? { history } : {}), params: allFor(doc.objects.find((o) => o.id === id)!) });
  const sub: ModelOpBatch = [{ op: 'updateObject', id: 'obj_loan', set: { supertype: 'obj_account' } }];
  const keys = Object.keys(objectParams) as (keyof typeof objectParams)[];

  it('1:1 without history hides history columns and subtype column while unset', () => {
    panel(apply(product, setPhysicalization('obj_loan', { pattern: '1:1' })), 'object', 'obj_loan');
    expect(screen.queryByRole('group', { name: 'History column names' })).toBeNull();
    expect(screen.queryByLabelText('Kind column name')).toBeNull();
    expect(screen.getByRole('group', { name: 'Surrogate key' })).toBeTruthy();
  });

  it.each<[string, ModelOpBatch, string]>([
    ['1:1', every(product, 'obj_loan', '1:1'), 'obj_loan'],
    ['1:1 keeping history', every(product, 'obj_loan', '1:1', 'scd2'), 'obj_loan'],
    ['a subtype.rollup supertype', [...sub, ...every(product, 'obj_account', 'subtype.rollup')], 'obj_account'],
    ['a subtype rolled up into its supertype', [...sub, ...setPhysicalization('obj_account', { pattern: 'subtype.rollup' }), ...every(product, 'obj_loan', '1:1')], 'obj_loan'],
    ['a subtype split from its supertype', [...sub, ...setPhysicalization('obj_account', { pattern: 'subtype.split' }), ...every(product, 'obj_loan', '1:1')], 'obj_loan'],
  ])('%s: every set param is shown, warned exactly where core says PHYS_PARAM_IGNORED', (_name, ops, id) => {
    const doc = apply(product, ops);
    const i = doc.objects.findIndex((o) => o.id === id);
    const at = `/objects/${i}/physicalization/params`;
    const ignored = physicalize(doc)
      .diagnostics.filter((d) => d.code === 'PHYS_PARAM_IGNORED' && d.path.startsWith(at))
      .flatMap((d) => (d.path === at ? keys.filter((k) => k !== 'columns') : [d.path.slice(at.length + 1)]));
    panel(doc, 'object', id);
    for (const k of keys) expect(screen.getAllByText(objectParams[k].title, { exact: false }).length).toBeGreaterThan(0);
    expect(warnings().map((w) => w.split(' does not apply')[0]).sort()).toEqual(ignored.map((k) => objectParams[k as keyof typeof objectParams].title).sort());
  });

  it("core's subtype PHYS_PARAM_IGNORED warnings read in plain words, by name (#152)", () => {
    const plain = (ops: ModelOpBatch) =>
      physicalize(apply(product, ops))
        .diagnostics.filter((d) => d.code === 'PHYS_PARAM_IGNORED')
        .map((d) => plainText(apply(product, ops), d));
    const rolled = plain([...sub, ...setPhysicalization('obj_account', { pattern: 'subtype.rollup' }), ...setPhysicalization('obj_loan', { pattern: '1:1', history: 'scd2', params: { partitionBy: ['att_loan_id'] } })]);
    expect(rolled.sort()).toEqual([
      "Loan is stored in Account's table (one table for all kinds), so Account's Keep history setting decides for it. Set Keep history to No on Loan.",
      "Loan is stored in Account's table (one table for all kinds), so only its column names can be changed. Clear its other settings.",
    ]);
    const split = plain([...sub, ...setPhysicalization('obj_account', { pattern: 'subtype.split', params: { discriminatorColumn: 'kind' } }), ...setPhysicalization('obj_loan', { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } })]);
    expect(split.sort()).toEqual([
      'Account: Kind column name only applies when kinds are stored as one table for all kinds, so it is ignored. Clear it.',
      "Loan shares Account's key, so it cannot have its own surrogate key. Clear it.",
    ]);
  });

  it('a relationship link-table param set on an FK relationship is shown with the warning core gives', () => {
    const doc = apply(product, setPhysicalization('rel_account_loans', { params: { tableName: 'x', auditColumns: [{ name: 'load_ts', logicalType: 'timestamp' }] } }));
    const codes = physicalize(doc).diagnostics.filter((d) => d.code === 'PHYS_PARAM_IGNORED').length;
    panel(doc, 'relationship', 'rel_account_loans');
    expect(warnings().map((w) => w.split(' does not apply')[0]).sort()).toEqual(['Audit columns', 'Link table name']);
    expect(codes).toBe(2);
  });
});

describe('Advanced (JSON)', () => {
  it('and the form edit the same value, both ways', () => {
    const p = panel(product, 'relationship', 'rel_account_loans');
    type('Parameters (JSON)', '{"fkReferences":"businessKey"}');
    p.commit();
    expect(field('Foreign key points to').value).toBe('businessKey');
    choose('Foreign key points to', 'surrogateKey');
    p.commit();
    expect(JSON.parse(field('Parameters (JSON)').value)).toEqual({ fkReferences: 'surrogateKey' });
  });

  it('object: JSON ticks the picker; the picker rewrites the JSON', () => {
    const p = panel(scd2Loan, 'object', 'obj_loan');
    type('Parameters (JSON)', '{"partitionBy":["att_maturity_date"]}');
    p.commit();
    const group = within(screen.getByRole('group', { name: 'Partition by' }));
    expect((group.getByLabelText('Maturity date') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(group.getByLabelText('Loan id'));
    p.commit();
    expect(JSON.parse(field('Parameters (JSON)').value)).toEqual({ partitionBy: ['att_maturity_date', 'att_loan_id'] });
  });
});

it('every retail-lending object and relationship renders its physicalization form', () => {
  for (const [, doc] of exampleModels) {
    for (const [kind, ids] of [['object', doc.objects.map((o) => o.id)], ['relationship', doc.relationships.map((r) => r.id)]] as const) {
      for (const id of ids) {
        panel(doc, kind, id);
        expect(screen.getByRole('region', { name: 'Physicalization' })).toBeTruthy();
        cleanup();
      }
    }
  }
});
