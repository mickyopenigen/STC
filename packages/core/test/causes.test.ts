// #313: one cause with what follows from it, and the fixes for a missing key.
import type { ModelDoc, ModelOp } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyOps, applyModelText, load, modelKind, serialize, validateText, type Diagnostic, type Fix } from '../src/index.js';
import { problemsOf } from '../src/query/index.js';

const empty = JSON.stringify({ $schema: 'https://schemas.stc.invalid/model.schema.v1.json', formatVersion: '1.3', model: { id: 'loans', name: 'Loans' }, settings: { targets: ['databricks'] }, imports: [], vvls: [], objects: [], relationships: [], physical: [], diagrams: [] });

/** The model after `ops`, with its tables generated as in the editor: left as they were while an error stands. */
function edit(text: string, ops: unknown[]): string {
  const r = applyModelText(text, ops, {}, false);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.text;
}
const read = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const validate = (text: string): Diagnostic[] => validateText('model', text, { gate: 'validate' });
const problems = (text: string) => problemsOf(read(text), validate(text));
const object = (name: string, attributes: object[], more: object = {}): unknown => ({ op: 'addObject', name, layers: ['logical'], ...more, attributes });
const attr = (name: string, fields?: object) => ({ name, logicalType: 'string', ...(fields ? { fields } : {}) });
const link = (from: string, to: string): unknown => ({ op: 'addRelationship', id: `rel_${from}_${to}`, name: `${from} ${to}`, from: `obj_${from}`, to: `obj_${to}`, cardinality: '1:N' });
const unkey = (id: string): unknown => ({ op: 'updateAttribute', id, unset: ['keyRole'] });

const three = edit(empty, [
  object('Customer', [attr('Customer number', { keyRole: 'primary' }), attr('Full name')]),
  object('Loan', [attr('Loan number', { keyRole: 'primary' })]),
  object('Address', [attr('Address number', { keyRole: 'primary' })]),
  link('customer', 'loan'),
  link('customer', 'address'),
]);

/** The model after a fix, as the canvas posts it. */
const fixed = (text: string, f: Fix): string => edit(text, f.ops);

describe('problemsOf', () => {
  const broken = edit(three, [unkey('att_customer_number')]);

  it('shows one missing key as one problem at the object, with every other error under it', () => {
    const found = validate(broken);
    expect(found.filter((d) => d.severity === 'error').length).toBeGreaterThan(5);
    const [p, ...rest] = problems(broken);
    expect(rest).toEqual([]);
    expect(p!.cause).toMatchObject({ severity: 'error', objectId: 'obj_customer', path: '/objects/1', message: 'Customer has no key, so relationships cannot point to it.' });
    expect(p!.followOns).toEqual(found); // nothing lost, order kept
  });

  it('offers the key the stored table still has, and applying it leaves no problem', () => {
    const [p] = problems(broken);
    expect(p!.fixes.map((f) => f.title)).toEqual(['Make Customer number the key of Customer', 'Give Customer a surrogate key that your load fills']);
    expect(p!.keyChoices).toBeUndefined();
    for (const f of p!.fixes) expect(problems(fixed(broken, f)).filter((x) => x.cause.severity === 'error')).toEqual([]);
    expect(fixed(broken, p!.fixes[0]!)).toBe(three);
  });

  it('with no key ever, offers the one attribute marked alternate or unique; otherwise lets the user choose', () => {
    const never = (...attributes: object[]) => edit(empty, [object('Customer', attributes), object('Loan', [attr('Loan number', { keyRole: 'primary' })]), link('customer', 'loan')]);
    const titles = (text: string) => problems(text)[0]!.fixes.map((f) => f.title);
    const choices = (text: string) => problems(text)[0]!.keyChoices?.map((f) => f.title);
    for (const marked of [{ keyRole: 'alternate' }, { unique: true }]) {
      const text = never(attr('Customer number', marked), attr('Full name'));
      expect(titles(text)[0]).toBe('Make Customer number the key of Customer');
      expect(choices(text)).toBeUndefined();
    }
    for (const unclear of [never(attr('Customer number'), attr('Email')), never(attr('Customer number', { unique: true }), attr('Email', { unique: true })), never(attr('Customer number'), attr('Email', { unique: true, nullable: true }))]) {
      expect(titles(unclear)).toEqual(['Give Customer a surrogate key that your load fills']);
      expect(choices(unclear)).toEqual(['Customer number', 'Email']);
      const chosen = read(fixed(unclear, problems(unclear)[0]!.keyChoices![1]!));
      expect(chosen.objects.find((o) => o.id === 'obj_customer')!.attributes[1]).toMatchObject({ keyRole: 'primary' });
      expect(chosen.objects.find((o) => o.id === 'obj_customer')!.attributes[1]!.nullable).toBeUndefined();
      expect(problems(serialize(chosen, modelKind)).filter((x) => x.cause.severity === 'error')).toEqual([]);
    }
  });

  it('puts relationships to a kind, and the kinds themselves, under the parent that lacks the key', () => {
    const kinds = edit(three, [object('Business customer', [attr('Tax number')], { fields: { supertype: 'obj_customer' } }), link('business_customer', 'loan'), unkey('att_customer_number')]);
    const found = problems(kinds);
    expect(found.map((p) => [p.cause.objectId, p.cause.path])).toEqual([['obj_customer', '/objects/2']]);
    expect(found[0]!.cause.message).toContain('subtype.split'); // core's own error at the object, not a made-up one
    for (const f of found[0]!.fixes) expect(problems(fixed(kinds, f)).filter((x) => x.cause.severity === 'error')).toEqual([]);
  });

  it('with history: the error about its versions is the cause', () => {
    const history = edit(three, [{ op: 'setPhysicalization', target: 'obj_customer', physicalization: { pattern: '1:1', history: 'scd2', params: { surrogateKey: { strategy: 'none' } } } }, unkey('att_customer_number')]);
    const found = problems(history).filter((p) => p.cause.severity === 'error');
    expect(found).toHaveLength(1);
    expect(found[0]!.cause.path).toMatch(/surrogateKey\/strategy$/);
    expect(found[0]!.fixes[0]!.title).toBe('Make Customer number the key of Customer');
  });

  it('an object without attributes is the cause of what points to it, whichever is reported first', () => {
    const bare = edit(three, [object('Branch', []), link('branch', 'loan')]);
    const found = problems(bare).filter((p) => p.cause.severity === 'error');
    expect(found.map((p) => p.cause.code)).toEqual(['TABLE_NO_COLUMNS']);
    expect(found[0]!.keyChoices).toBeUndefined();
    const all = validate(bare);
    expect(problemsOf(read(bare), [...all].reverse()).filter((p) => p.cause.severity === 'error')).toHaveLength(1);
  });

  it('two objects without a key are two problems; anything else stays its own problem with its own fixes', () => {
    const two = edit(three, [unkey('att_customer_number'), unkey('att_loan_number')]);
    const both = problems(two);
    expect(both.map((p) => [p.cause.code, p.cause.objectId])).toEqual(expect.arrayContaining([['PHYS_PARAM_INVALID', 'obj_customer'], ['TABLE_NO_PRIMARY_KEY', 'obj_loan']]));
    const found = validate(two);
    const listed = problemsOf(read(two), found).flatMap((p) => [p.cause, ...p.followOns]).filter((d) => found.includes(d));
    expect([...listed].sort((a, b) => found.indexOf(a) - found.indexOf(b))).toEqual(found); // each exactly once
    const stale = read(three);
    stale.physical[0]!.name = 'old';
    const [drift] = problemsOf(stale, validate(serialize(stale, modelKind)));
    expect(drift).toMatchObject({ cause: { code: 'PHYSICAL_DRIFT' }, followOns: [], fixes: [{ title: 'Run stc physicalize' }] });
  });

  it('a fix is one batch, so one undo takes it back', () => {
    const [p] = problems(broken);
    const r = applyOps(read(broken), p!.fixes[0]!.ops as ModelOp[], modelKind);
    expect(r.ok && serialize((applyOps(r.doc, r.inverse, modelKind) as { doc: ModelDoc }).doc, modelKind)).toBe(broken);
  });
});
