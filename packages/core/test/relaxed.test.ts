import { readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { applyText, load, modelKind, physicalize, physicalizeText, serialize, validateText } from '../src/index.js';

// #86: opinion rules are warnings, FKs fall back to the surrogate key, settings.diagnostics re-levels warnings.
const fx = (code: string): string => readFileSync(new URL(`./fixtures/errors/${code}/input.json`, import.meta.url), 'utf8');
const doc = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
  return r.doc;
};
const without = <T extends object>(x: T, key: keyof T): T => {
  const y = { ...x };
  delete y[key];
  return y;
};
const text = (d: ModelDoc): string => serialize(d, modelKind);
const found = (t: string): string[][] => validateText('model', t, { gate: 'validate' }).map((d) => [d.code, d.severity, d.path]);

describe('relaxed rules generate with a warning', () => {
  it.each(['REALIZES_LAYER_INVALID', 'NAMING_STYLE', 'PHYS_PARAM_IGNORED', 'SCD2_NO_SURROGATE'])('%s: physical output matches its golden', (code) => {
    const r = physicalizeText(text({ ...doc(fx(code)), physical: [] }));
    if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
    expectGolden(import.meta.url, `physical.relaxed.${code}.json`, r.text);
    expect(found(r.text).map(([c, s]) => [c, s])).toEqual([[code, 'warning']]);
  });

  it('scd2 without a surrogate is keyed by business key + valid-from; with no key at all it is an error', () => {
    const d = doc(fx('SCD2_NO_SURROGATE'));
    expect(physicalize(d).physical[0]?.primaryKey).toEqual(['col_borrower__borrower_id', 'col_borrower__valid_from']);
    const keyless = { ...d, objects: d.objects.map((o) => ({ ...o, attributes: o.attributes.map((a) => without(a, 'keyRole')) })) };
    expect(physicalize(keyless).diagnostics.map((x) => [x.code, x.path])).toEqual([['PHYS_PARAM_INVALID', '/settings/surrogateKey/strategy']]);
  });

  it('an FK to an scd2 table by business key warns, whether or not the table has a surrogate key', () => {
    const d = doc(fx('SCD2_FK_BUSINESS_KEY'));
    expect(physicalize(d).diagnostics.map((x) => [x.code, x.severity])).toEqual([['SCD2_FK_BUSINESS_KEY', 'warning']]);
    const noSk = { ...d, settings: { surrogateKey: { strategy: 'none' as const } } };
    expect(physicalize(noSk).diagnostics.map((x) => x.code).sort()).toEqual(['SCD2_FK_BUSINESS_KEY', 'SCD2_NO_SURROGATE']);
    expect(physicalize({ ...d, settings: { surrogateKey: { strategy: 'identity' as const } } }).diagnostics).toEqual([]);
  });

  it('a to-end FK pin without bridge is ignored', () => {
    const d = doc(fx('PHYS_PARAM_IGNORED'));
    const pinned = { ...d, relationships: d.relationships.map((r) => ({ ...r, physicalization: { params: { fkColumns: [{ end: 'to' as const, name: 'x' }] } } })) };
    const r = physicalize(pinned);
    expect(r.diagnostics.map((x) => [x.code, x.path])).toEqual([['PHYS_PARAM_IGNORED', '/relationships/0/physicalization/params/fkColumns/0']]);
    expect(r.physical).toEqual(physicalize({ ...d, relationships: d.relationships.map((r) => without(r, 'physicalization')) }).physical);
  });

  it('reports a realizes cycle through other objects as an error on each object in it', () => {
    const d = doc(fx('REALIZES_LAYER_INVALID'));
    const loop = { ...d, objects: d.objects.map((o) => (o.id === 'obj_canonical_loan' ? { ...o, realizes: ['obj_mart_loan'] } : o)) };
    expect(found(text(loop)).filter(([c]) => c === 'REALIZES_CYCLE')).toEqual([
      ['REALIZES_CYCLE', 'error', '/objects/0/realizes/0'],
      ['REALIZES_CYCLE', 'error', '/objects/1/realizes/0'],
    ]);
  });
});

describe('FK to an object without key attributes', () => {
  const d = doc(fx('PHYS_PARAM_IGNORED'));
  const keyless: ModelDoc = {
    ...d,
    settings: { fkReferences: 'businessKey', surrogateKey: { strategy: 'identity' } },
    objects: d.objects.map((o) => (o.id === 'obj_borrower' ? { ...o, attributes: o.attributes.map((a) => without(a, 'keyRole')) } : o)),
    relationships: d.relationships.map((r) => without(r, 'physicalization')),
  };

  it('falls back to the surrogate key', () => {
    const r = physicalize(keyless);
    expect(r.diagnostics).toEqual([]);
    expect(r.physical.find((t) => t.id === 'tbl_loan')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_borrower', columns: ['col_borrower__surrogate_key'] });
  });

  it('is an error when there is no surrogate key either', () => {
    const none = { ...keyless, settings: { fkReferences: 'businessKey' as const } };
    expect(physicalize(none).diagnostics.map((x) => [x.code, x.path])).toEqual([['PHYS_PARAM_INVALID', '/relationships/0']]);
  });
});

describe('a table with no primary key (D84)', () => {
  type Obj = ModelDoc['objects'][number];
  type Attr = Obj['attributes'][number];
  const attr = (id: string, extra: Partial<Attr> = {}): Attr => ({ id: `att_${id}`, name: id, logicalType: 'string', ...extra });
  const obj = (id: string, attributes: Attr[], extra: Partial<Obj> = {}): Obj => ({ id: `obj_${id}`, name: id, layers: ['logical'], attributes, ...extra });
  const model = (objects: Obj[], settings: ModelDoc['settings'] = {}, relationships: ModelDoc['relationships'] = []): ModelDoc => ({ ...doc(fx('TABLE_NO_PRIMARY_KEY')), objects, settings, relationships });
  const codes = (d: ModelDoc): (string | null)[][] => physicalize(d).diagnostics.map((x) => [x.code, x.objectId]);
  const fixes = (d: ModelDoc): { title: string; ops: object[] }[] => physicalize(d).diagnostics.flatMap((x) => x.fixes ?? []).map(({ title, ops }) => ({ title, ops }));
  const warned = (id: string): string[][] => [['TABLE_NO_PRIMARY_KEY', `obj_${id}`]];
  const surrogate = { strategy: 'identity' as const };

  it('names the object, can be switched off or raised', () => {
    const d = model([obj('note', [attr('text')])]);
    expect(physicalize(d).diagnostics).toMatchObject([{ severity: 'warning', message: 'note has no primary key, so nothing in its table tells one row from another.' }]);
    expect(codes({ ...d, settings: { diagnostics: { TABLE_NO_PRIMARY_KEY: 'off' } } })).toEqual([]);
    expect(physicalize({ ...d, settings: { diagnostics: { TABLE_NO_PRIMARY_KEY: 'error' } } }).diagnostics[0]?.severity).toBe('error');
  });

  it('a foreign key, unique or not, is not a primary key; a surrogate key or a link table has one', () => {
    const loan = obj('loan', [attr('no', { keyRole: 'primary' })]);
    const note = obj('note', [attr('text')]);
    const rel = { id: 'rel_a', name: 'about', from: 'obj_loan', to: 'obj_note', cardinality: '1:N' as const };
    expect(codes(model([loan, note], {}, [rel]))).toEqual(warned('note'));
    expect(codes(model([loan, obj('note', [])], {}, [rel]))).toEqual(warned('note')); // only the FK column: TABLE_NO_COLUMNS does not apply
    expect(codes(model([loan, note], { surrogateKey: surrogate }, [rel]))).toEqual([]);
    expect(codes(model([loan, obj('note', [attr('text', { keyRole: 'primary' })])], {}, [{ ...rel, cardinality: 'M:N' }]))).toEqual([]);
  });

  it('is left out where the missing key is already an error', () => {
    const note = obj('note', [attr('text')]);
    const child = obj('reply', [attr('no', { keyRole: 'primary' })]);
    expect(codes(model([note, child], {}, [{ id: 'rel_a', name: 'answers', from: 'obj_note', to: 'obj_reply', cardinality: '1:N' }]))).toEqual([['PHYS_PARAM_INVALID', 'rel_a']]);
    expect(codes(model([obj('note', [])]))).toEqual([['TABLE_NO_COLUMNS', 'obj_note']]);
    expect(codes(model([{ ...note, physicalization: { pattern: '1:1', history: 'scd2', params: { surrogateKey: { strategy: 'none' } } } }]))).toEqual([['PHYS_PARAM_INVALID', 'obj_note']]);
    expect(codes(model([{ ...note, physicalization: { pattern: '1:1', history: 'scd2' } }]))).toEqual([]);
  });

  it('kinds: once for one table for all kinds, on the parent alone for a table per kind, each for tables of their own', () => {
    const tree = (pattern?: '1:1' | 'subtype.rollup'): ModelDoc =>
      model([obj('note', [attr('text')], pattern && { physicalization: { pattern } }), obj('memo', [attr('memo')], { supertype: 'obj_note' }), obj('letter', [attr('letter')], { supertype: 'obj_note' })]);
    expect(codes(tree('subtype.rollup'))).toEqual(warned('note'));
    expect(codes(tree())).toEqual([['PHYS_PARAM_INVALID', 'obj_note']]);
    expect(codes(tree('1:1')).map(([, id]) => id).sort()).toEqual(['obj_letter', 'obj_memo', 'obj_note']);
    const [fix] = fixes(tree('subtype.rollup'));
    expect(fix?.ops).toEqual([{ op: 'setPhysicalization', target: 'obj_note', physicalization: { pattern: 'subtype.rollup', params: { surrogateKey: surrogate } } }]);
  });

  it('offers the only alternate key when it cannot be empty, and the kind of surrogate key the model uses', () => {
    const titles = (a: Attr[], settings?: ModelDoc['settings']): string[] => fixes(model([obj('note', a)], settings)).map((f) => f.title);
    const sk = 'Give note a surrogate key that your load fills';
    expect(titles([attr('code', { keyRole: 'alternate' }), attr('text')])).toEqual(['Make code the primary key of note', sk]);
    expect(titles([attr('code', { keyRole: 'alternate', nullable: true })])).toEqual([sk]);
    expect(titles([attr('code', { keyRole: 'alternate' }), attr('ref', { keyRole: 'alternate' })])).toEqual([sk]);
    expect(titles([attr('note sk')])).toEqual([]); // the column name is taken
    const own = model([{ ...obj('note', [attr('text')]), physicalization: { pattern: '1:1', params: { tableName: 'notes', surrogateKey: { strategy: 'none' } } } }], { surrogateKey: { strategy: 'hash' } });
    expect(fixes(own)[0]?.ops).toEqual([{ op: 'setPhysicalization', target: 'obj_note', physicalization: { pattern: '1:1', params: { tableName: 'notes', surrogateKey: { strategy: 'hash' } } } }]);
  });
});

describe('settings.diagnostics', () => {
  const style = doc(fx('NAMING_STYLE'));
  const level = (d: ModelDoc, diagnostics: Record<string, 'off' | 'warning' | 'error'>): string => text({ ...d, settings: { ...d.settings, diagnostics } });

  it('silences or promotes a warning-class code', () => {
    expect(found(level(style, { NAMING_STYLE: 'off' }))).toEqual([]);
    expect(found(level(style, { NAMING_STYLE: 'warning' }))).toEqual([['NAMING_STYLE', 'warning', '/objects/0/physicalization/params/columns/0/physicalName']]);
    const promoted = level(style, { NAMING_STYLE: 'error' });
    expect(found(promoted)).toEqual([['NAMING_STYLE', 'error', '/objects/0/physicalization/params/columns/0/physicalName']]);
    expect(physicalizeText(promoted).ok).toBe(false);
  });

  it('covers FMT_NOT_CANONICAL, and a promoted rule warning blocks apply', () => {
    const fmt = (t: string): string[] => found(t.replace('\n', '\n\n')).map(([c]) => c ?? '');
    expect(fmt(level(style, { NAMING_STYLE: 'off' }))).toEqual(['FMT_NOT_CANONICAL']);
    expect(fmt(level(style, { NAMING_STYLE: 'off', FMT_NOT_CANONICAL: 'off' }))).toEqual([]);
    const realizes = doc(fx('REALIZES_LAYER_INVALID'));
    const r = applyText('model', level(realizes, { REALIZES_LAYER_INVALID: 'error' }), [{ op: 'updateObject', id: 'obj_mart_loan', set: { description: 'x' } }]);
    expect(r.ok ? [] : r.errors.map((x) => [x.code, x.severity])).toEqual([['REALIZES_LAYER_INVALID', 'error']]);
  });

  it('cannot silence or downgrade a structural error', () => {
    const cycle = doc(fx('REALIZES_CYCLE'));
    expect(found(level(cycle, { REALIZES_CYCLE: 'off' }))).toEqual([['REALIZES_CYCLE', 'error', '/objects/0/realizes/0']]);
    expect(found(level(cycle, { REALIZES_CYCLE: 'warning' }))).toEqual([['REALIZES_CYCLE', 'error', '/objects/0/realizes/0']]);
    const scd2 = doc(fx('SCD2_NO_SURROGATE'));
    const keyless = { ...scd2, objects: scd2.objects.map((o) => ({ ...o, attributes: o.attributes.map((a) => without(a, 'keyRole')) })) };
    expect(physicalize({ ...keyless, settings: { ...keyless.settings, diagnostics: { PHYS_PARAM_INVALID: 'off' } } }).diagnostics.map((x) => x.code)).toEqual(['PHYS_PARAM_INVALID']);
  });

  it('rejects an unknown level in the schema', () => {
    expect(load(level(style, { NAMING_STYLE: 'loud' as 'off' }), modelKind).ok).toBe(false);
  });
});
