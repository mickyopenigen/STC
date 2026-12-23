import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyModelText, describeOps, load, modelKind, namePins, parseNameMap, physicalizeText, pinsOf, renameMany, unpinNames } from '../src/index.js';

const doc = (t: string): ModelDoc => {
  const r = load(t, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const key = (id: string, name: string, extra: object = {}) => ({ id, name, logicalType: 'string', keyRole: 'primary', ...extra });
const pinned = (tableName: string, columns: [string, string][] = []) => ({ pattern: '1:1', params: { tableName, columns: columns.map(([attr, physicalName]) => ({ attr, physicalName })) } });
// A branch's key is part of the borrower's key; a loan points to both, and the two foreign keys share its BR_CD column.
const start = physicalizeText(
  JSON.stringify({
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.13',
    model: { id: 'legacy', name: 'Legacy' },
    settings: {},
    imports: [],
    vvls: [],
    objects: [
      { id: 'obj_br', name: 'BR', layers: ['logical'], attributes: [key('att_br_cd', 'BR_CD')], physicalization: pinned('BR', [['att_br_cd', 'BR_CD']]) },
      {
        id: 'obj_brw',
        name: 'BRW',
        layers: ['logical'],
        attributes: [key('att_brw_br_cd', 'BR_CD', { fkOf: { relationship: 'rel_br_brw' } }), key('att_brw_no', 'BRW_NO')],
        physicalization: pinned('BRW', [['att_brw_br_cd', 'BR_CD'], ['att_brw_no', 'BRW_NO']]),
      },
      {
        id: 'obj_ln',
        name: 'LN',
        layers: ['logical'],
        attributes: [key('att_ln_no', 'LN_NO'), { id: 'att_strt_dt', name: 'STRT_DT', logicalType: 'date' }, { id: 'att_end_dt', name: 'END_DT', logicalType: 'date' }],
        physicalization: { pattern: '1:1', params: { ...pinned('LN', [['att_ln_no', 'LN_NO'], ['att_strt_dt', 'STRT_DT'], ['att_end_dt', 'END_DT']]).params, partitionBy: ['att_strt_dt'] } },
      },
    ],
    relationships: [
      { id: 'rel_br_brw', name: 'BR_BRW', from: 'obj_br', to: 'obj_brw', cardinality: '1:N' },
      { id: 'rel_brw_ln', name: 'BRW_LN', from: 'obj_brw', to: 'obj_ln', cardinality: '1:N', physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_brw_no', name: 'BORR' }] } } },
    ],
    physical: [],
    diagrams: [],
  }),
);
if (!start.ok) throw new Error(JSON.stringify(start.errors));
const text = start.text;
const tables = (d: ModelDoc): Record<string, string[]> => Object.fromEntries(d.physical.map((t) => [t.name, t.columns.map((c) => c.name).sort()]));
const rows = (csv: string) => {
  const r = parseNameMap(csv);
  expect(r.errors).toEqual([]);
  return r.rows;
};
const run = (csv: string, physical: boolean): ModelDoc => {
  const r = renameMany(doc(text), rows(csv), physical);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const out = applyModelText(text, r.ops, {}, 'required');
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  const back = applyModelText(out.text, out.inverse);
  expect(back.ok && back.text).toBe(text);
  return doc(out.text);
};
const errors = (csv: string) => {
  const r = renameMany(doc(text), rows(csv), false);
  return r.ok ? [] : r.errors;
};

describe('parseNameMap', () => {
  it('reads what a spreadsheet saves: header, quotes, other separators, comments, empty columns', () => {
    const two = [{ old: 'A.B', name: 'Say "x", y' }, { old: 'C', name: 'Dee' }];
    for (const csv of ['﻿Old,New\r\nA.B,"Say ""x"", y"\r\n\r\nC,Dee,,\r\n', '# mine\nA.B;"Say ""x"", y"\n;;\nC; Dee\n', 'A.B\tSay "x", y\nC\tDee'])
      expect(rows(csv).map(({ old, name }) => ({ old, name }))).toEqual(two);
    expect(rows('old,new\n\nA,B')[0]!.line).toBe(3);
  });

  it('reports every bad line with its number', () => {
    expect(parseNameMap('A\nB,C,D\n,E\n"F,G\nH,I').errors.map((e) => [e.line, e.message.split(/[.,]/)[0]])).toEqual([
      [1, 'A has no new name'],
      [2, 'there are 3 values'],
      [3, 'the old name is missing before E'],
      [4, 'a double quote is not closed or not doubled'],
    ]);
    expect(parseNameMap('old,new\n').errors).toHaveLength(1);
  });
});

describe('renameMany', () => {
  const ALL = 'LN,Loan\nBR,Branch\nBRW,Borrower\nBR.BR_CD,Branch code\nBRW.BRW_NO,Borrower number\nLN.LN_NO,Loan number\nLN.STRT_DT,Start date\nLN.END_DT,End date';

  it('renames everything with its tables and columns, foreign keys too, and keeps other settings', () => {
    const d = run(ALL, true);
    expect(tables(d)).toEqual({
      branch: ['branch_code'],
      borrower: ['borrower_number', 'branch_code'],
      loan: ['borrower_number', 'branch_code', 'end_date', 'loan_number', 'start_date'],
    });
    expect(namePins(d)).toEqual([]);
    expect(d.objects[2]!.physicalization).toEqual({ pattern: '1:1', params: { partitionBy: ['att_strt_dt'] } });
    expect(d.objects[1]!.attributes[0]!.name).toBe('Branch code'); // follows the key it points to
  });

  it('without physical every pinned name stays, and is listed', () => {
    const r = renameMany(doc(text), rows('LN,Loan\nLN.LN_NO,Loan number'), false);
    expect(r.ok && r.pinned.map((p) => p.name)).toEqual(['LN', 'LN_NO']);
    expect(Object.keys(tables(run(ALL, false))).sort()).toEqual(['BR', 'BRW', 'LN']);
  });

  it('swaps names, in any order', () => {
    for (const csv of ['LN,BRW\nBRW,LN\nLN.STRT_DT,END_DT\nLN.END_DT,STRT_DT', 'LN.END_DT,STRT_DT\nLN.STRT_DT,END_DT\nBRW,LN\nLN,BRW']) {
      const d = run(csv, true);
      expect(d.objects.map((o) => o.name)).toEqual(['BR', 'LN', 'BRW']);
      expect(d.objects[2]!.attributes.map((a) => a.name)).toEqual(['LN_NO', 'END_DT', 'STRT_DT']);
    }
  });

  it('a row for the foreign key attribute itself wins over following its key', () => {
    expect(run('BR.BR_CD,Branch code\nBRW.BR_CD,Home branch', true).objects[1]!.attributes[0]!.name).toBe('Home branch');
  });

  it('names the line and the reason of every row it cannot use', () => {
    expect(errors('Nope,X\nBR_CD,Y\nLN,Loan\nobj_ln,Credit\nLN.BORR,Z')).toEqual([
      { line: 1, message: 'the model has no Nope. Use the name of an object, relationship or code list, or Object.Attribute; stc show lists them.' },
      { line: 2, message: 'BR_CD is the name of 2 things. Use one of: BR.BR_CD, BRW.BR_CD.' },
      { line: 4, message: 'LN already gets a new name on line 3.' },
      { line: 5, message: 'LN.BORR is a foreign key column. It is generated from BRW.BRW_NO and gets its name there, so remove this line.' },
    ]);
  });
});

it('pinsOf: an object covers its table, its columns and the foreign key columns in it', () => {
  const d = doc(text);
  const names = (...ids: string[]) => pinsOf(d, ids).map((p) => p.name);
  expect(names('obj_ln')).toEqual(['LN', 'LN_NO', 'STRT_DT', 'END_DT', 'BORR']);
  expect(names('att_strt_dt')).toEqual(['STRT_DT']);
  expect(names('rel_brw_ln')).toEqual(['BORR']);
  expect(unpinNames(d, pinsOf(d, ['obj_br'])).unpinned.map((p) => p.name)).toEqual(['BR', 'BR_CD']);
});

it('unpinNames keeps a name that lets two foreign keys share a column', () => {
  const d = doc(text);
  // The loan's own branch, in the column that the borrower's branch code also uses.
  d.objects[0]!.attributes[0]!.name = 'Branch code';
  d.relationships.push({ id: 'rel_br_ln', name: 'BR_LN', from: 'obj_br', to: 'obj_ln', cardinality: '1:N' });
  const p = physicalizeText(JSON.stringify({ ...d, physical: [] }));
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  const shared = doc(p.text);
  const before = Object.fromEntries(shared.physical.map((t) => [t.id, t.columns.length]));
  const r = unpinNames(shared);
  const out = applyModelText(p.text, r.ops, {}, 'required');
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  expect(Object.fromEntries(doc(out.text).physical.map((t) => [t.id, t.columns.length]))).toEqual(before);
  expect(r.kept.length).toBeGreaterThan(0);
});

it('describeOps lists every op with its fields', () => {
  const ops = describeOps('model');
  expect(ops.find((o) => o.op === 'assignVvl')).toEqual({ op: 'assignVvl', required: ['attributeId', 'vvlRef'], optional: [] });
  expect(ops.find((o) => o.op === 'updateVvl')).toMatchObject({ required: ['id'], optional: ['set', 'unset'], inside: { key: 'set', names: ['name', 'description'] } });
  expect(describeOps('registry').map((o) => o.op)).toEqual(['addModel', 'removeModel', 'addLink', 'removeLink']);
});
