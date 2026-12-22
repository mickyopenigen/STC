import type { ModelDoc, ModelOp } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyModelText, applyText, load, modelKind, namePins, physicalizeText, unpinNames, unpinOps, validateText } from '../src/index.js';

// #212: every kind of pinned name on a fictional legacy lender, with non-name overrides beside them.
const attr = (id: string, name: string, extra: object = {}) => ({ id, name, logicalType: 'string', ...extra });
const model = {
  $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
  formatVersion: '1.11',
  model: { id: 'legacy', name: 'Legacy' },
  settings: {},
  imports: [],
  vvls: [],
  objects: [
    {
      id: 'obj_borrower',
      name: 'Borrower',
      layers: ['logical'],
      attributes: [attr('att_borrower_id', 'Borrower id', { keyRole: 'primary' }), attr('att_email', 'Email'), attr('att_region', 'Region')],
      physicalization: {
        pattern: '1:1',
        params: {
          tableName: 'BRW_MST',
          columns: [
            { attr: 'att_borrower_id', physicalName: 'BRW_ID', physicalType: 'VARCHAR(12)' },
            { attr: 'att_email', physicalName: 'EML' },
            { attr: 'att_region', physicalType: 'CHAR(2)' },
          ],
          clusterBy: ['att_region'],
        },
      },
    },
    { id: 'obj_loan', name: 'Loan', layers: ['logical'], attributes: [attr('att_loan_id', 'Loan id', { keyRole: 'primary' })], physicalization: { pattern: '1:1', params: { tableName: 'LN_MST' } } },
  ],
  relationships: [
    {
      id: 'rel_guarantees',
      name: 'Guarantees',
      from: 'obj_borrower',
      to: 'obj_loan',
      cardinality: 'M:N',
      physicalization: { pattern: 'bridge', params: { tableName: 'BRW_LN_XREF', fkColumns: [{ end: 'to', attr: 'att_loan_id', name: 'XLN' }] } },
    },
    { id: 'rel_takes', name: 'Takes', from: 'obj_borrower', to: 'obj_loan', cardinality: '1:N', physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_borrower_id', name: 'LN_BRW' }] } } },
  ],
  physical: [],
  diagrams: [],
};
const start = physicalizeText(JSON.stringify(model));
if (!start.ok) throw new Error(JSON.stringify(start.errors));
const text = start.text;
const doc = (t: string): ModelDoc => {
  const r = load(t, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const names = (t: string): Record<string, string[]> => Object.fromEntries(doc(t).physical.map((p) => [p.name, p.columns.map((c) => c.name).sort()]));
/** Applies as one batch, and checks that its inverse restores the text byte for byte. */
const apply = (t: string, ops: readonly ModelOp[]): string => {
  const r = applyModelText(t, ops, {}, 'required');
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const back = applyModelText(r.text, r.inverse);
  expect(back.ok && back.text).toBe(t);
  return r.text;
};

describe('unpinNames', () => {
  it('drops every pinned table, column, FK column and link table name, and nothing else', () => {
    expect(names(text)).toEqual({ BRW_MST: ['BRW_ID', 'EML', 'region'], LN_MST: ['LN_BRW', 'loan_id'], BRW_LN_XREF: ['BRW_ID', 'XLN'] });
    const r = unpinNames(doc(text));
    expect(r.kept).toEqual([]);
    expect(r.unpinned.map((p) => [p.element, p.kind, p.name])).toEqual([
      ['obj_borrower', 'table', 'BRW_MST'],
      ['att_borrower_id', 'column', 'BRW_ID'],
      ['att_email', 'column', 'EML'],
      ['obj_loan', 'table', 'LN_MST'],
      ['rel_guarantees', 'table', 'BRW_LN_XREF'],
      ['rel_guarantees', 'foreignKey', 'XLN'],
      ['rel_takes', 'foreignKey', 'LN_BRW'],
    ]);
    expect(r.ops).toEqual([
      {
        op: 'setPhysicalization',
        target: 'obj_borrower',
        physicalization: { pattern: '1:1', params: { columns: [{ attr: 'att_borrower_id', physicalType: 'VARCHAR(12)' }, { attr: 'att_region', physicalType: 'CHAR(2)' }], clusterBy: ['att_region'] } },
      },
      { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1' } },
      { op: 'setPhysicalization', target: 'rel_guarantees', physicalization: { pattern: 'bridge' } },
      { op: 'setPhysicalization', target: 'rel_takes', physicalization: null },
    ]);
    const out = apply(text, r.ops);
    expect(names(out)).toEqual({ borrower: ['borrower_id', 'email', 'region'], loan: ['borrower_id', 'loan_id'], guarantees: ['borrower_id', 'loan_id'] });
    expect(namePins(doc(out))).toEqual([]);
    expect(validateText('model', out, { gate: 'validate' })).toEqual([]);
  });

  it.each([
    ['obj_borrower', ['BRW_MST']],
    ['att_borrower_id', ['BRW_ID']],
    ['rel_guarantees', ['BRW_LN_XREF', 'XLN']],
    ['att_region', []],
  ])('for one element, %s, drops only its own names', (id, expected) => {
    const r = unpinNames(doc(text), id);
    expect(r.unpinned.map((p) => p.name)).toEqual(expected);
    if (!expected.length) return expect(r.ops).toEqual([]);
    expect(namePins(doc(apply(text, r.ops)))).toHaveLength(7 - expected.length);
  });

  it('keeps and reports a pin whose generated name is taken, and unpins the rest', () => {
    const renamed = applyModelText(text, [{ op: 'updateAttribute', id: 'att_email', set: { name: 'Region' } }]);
    if (!renamed.ok) throw new Error(JSON.stringify(renamed.errors));
    const r = unpinNames(doc(renamed.text));
    expect(r.kept.map((k) => [k.pin.name, k.errors.map((e) => e.code)])).toEqual([['EML', ['NAMING_VIOLATION']]]);
    expect(r.unpinned).toHaveLength(6);
    expect(namePins(doc(apply(renamed.text, r.ops))).map((p) => p.name)).toEqual(['EML']);
  });

  it('a name that comes free once a later pin is gone is not kept', () => {
    const d = doc(text);
    d.objects[1]!.physicalization!.params!.tableName = 'borrower';
    d.objects[0]!.attributes[1]!.name = 'Region'; // a lasting clash, so the pins are tried in turn
    expect(unpinNames(d).kept.map((k) => k.pin.name)).toEqual(['EML']);
  });
});

it("applyModelText refuses a 'required' batch whose names clash, where a plain batch keeps the logical edit", () => {
  const d = doc(text);
  const ops = [{ op: 'updateAttribute', id: 'att_email', set: { name: 'Region' } }, ...unpinOps(d, namePins(d).filter((p) => p.element === 'att_email'))];
  expect(applyText('model', text, ops)).toMatchObject({ ok: true });
  expect(applyModelText(text, ops, {}, 'required')).toMatchObject({ ok: false, errors: [{ code: 'NAMING_VIOLATION' }] });
  expect(applyModelText(text, ops)).toMatchObject({ ok: true, physicalized: false, warnings: [{ code: 'NAMING_VIOLATION' }] });
});
