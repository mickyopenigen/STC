import type { ModelDoc, ModelOp } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyOps, load, modelKind, physicalize, serialize } from '../src/index.js';
import { fkMappings, identifyingBlocked, keepIdentifying, setIdentifying } from '../src/query/index.js';

const empty = load(JSON.stringify({ $schema: 'https://schemas.stc.invalid/model.schema.v1.json', formatVersion: '1.3', model: { id: 'loans', name: 'Loans' }, settings: { targets: ['databricks'] }, imports: [], vvls: [], objects: [], relationships: [], physical: [], diagrams: [] }), modelKind);
if (!empty.ok) throw new Error(JSON.stringify(empty.errors));

function run(doc: ModelDoc, ops: readonly unknown[]): ModelDoc {
  const r = applyOps(doc, ops as ModelOp[], modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
}
const object = (name: string, attributes: unknown[], more: object = {}): unknown => ({ op: 'addObject', name, layers: ['logical'], ...more, attributes });
const key = (name: string, logicalType = 'integer', more: object = {}): unknown => ({ name, logicalType, fields: { keyRole: 'primary', ...more } });
const link = (from: string, to: string, name = 'has', more: object = {}): unknown => ({ op: 'addRelationship', id: `rel_${from}_${to}${name === 'has' ? '' : `_${name}`}`, name, from: `obj_${from}`, to: `obj_${to}`, cardinality: '1:N', ...more });
const history = (target: string, params?: object): unknown => ({ op: 'setPhysicalization', target, physicalization: { pattern: '1:1', history: 'scd2', ...(params && { params }) } });

const diags = (doc: ModelDoc) => physicalize(doc).diagnostics.filter((d) => d.code !== 'SCD2_NO_SURROGATE');
const errors = (doc: ModelDoc) => diags(doc).filter((d) => d.severity === 'error').map((d) => d.message);
const table = (doc: ModelDoc, name: string) => physicalize(doc).physical.find((t) => t.name === name)!;
const state = (doc: ModelDoc, rel: string) => fkMappings(doc).get(rel)?.identifying;
const pairs = (doc: ModelDoc, rel: string) => fkMappings(doc).get(rel)!.ends[0]!.pairs.map((p) => `${p.column}->${p.references.column}`);
const pk = (doc: ModelDoc, name: string) => {
  const t = table(doc, name);
  return t.primaryKey?.map((id) => t.columns.find((c) => c.id === id)!.name);
};
const cols = (doc: ModelDoc, name: string) => table(doc, name).columns.map((c) => `${c.id} ${c.name} ${c.physicalType}`).sort();
const attrs = (doc: ModelDoc, id: string) => doc.objects.find((o) => o.id === id)!.attributes;

/** Turns it on; checks what every case must hold: no errors, one batch, idempotent, byte-exact undo. */
function on(doc: ModelDoc, rel: string): ModelDoc {
  expect(identifyingBlocked(doc, rel)).toBeUndefined();
  return toggled(doc, rel, true);
}
function toggled(doc: ModelDoc, rel: string, to: boolean): ModelDoc {
  const r = applyOps(doc, setIdentifying(doc, rel, to), modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  expect(errors(r.doc)).toEqual([]);
  expect(state(r.doc, rel)).toBe(to ? 'yes' : 'no');
  expect(setIdentifying(r.doc, rel, to)).toEqual([]);
  const back = applyOps(r.doc, r.inverse, modelKind);
  expect(back.ok && serialize(back.doc, modelKind)).toBe(serialize(doc, modelKind));
  return r.doc;
}

const chain = run(empty.doc, [
  object('Loan', [key('Loan no', 'string', { length: 20 }), { name: 'Opened on', logicalType: 'date' }]),
  object('Instalment', [key('Instalment no'), { name: 'Due on', logicalType: 'date' }]),
  object('Payment', [key('Payment no')]),
  link('loan', 'instalment'),
  link('instalment', 'payment'),
]);
const LI = 'rel_loan_instalment';
const IP = 'rel_instalment_payment';

describe('setIdentifying (D75, #217)', () => {
  it('on: a child that has kinds keeps storing a table per kind when a column setting has to be written on it (D78)', () => {
    const doc = on(run(chain, [object('Late instalment', [], { fields: { supertype: 'obj_instalment' } }), { op: 'setPhysicalization', target: LI, physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_loan_no', name: 'loan_ref' }] } } }]), LI);
    expect(doc.objects.find((o) => o.id === 'obj_instalment')!.physicalization).toMatchObject({ pattern: 'subtype.split', params: { columns: [{ physicalName: 'loan_ref' }] } });
    expect(pk(doc, 'late_instalment')).toEqual(['loan_ref', 'instalment_no']);
  });

  it('on: adds a primary attribute that copies the parent key and keeps the FK column as it was', () => {
    const doc = on(chain, LI);
    expect(attrs(doc, 'obj_instalment').map((a) => a.name)).toEqual(['Loan no', 'Instalment no', 'Due on']);
    expect(attrs(doc, 'obj_instalment')[0]).toMatchObject({ logicalType: 'string', length: 20, keyRole: 'primary', fkOf: { relationship: LI, attr: 'att_loan_no' } });
    expect(doc.relationships.find((r) => r.id === LI)!.toOptional).toBe(false);
    expect(cols(doc, 'instalment')).toEqual(cols(chain, 'instalment'));
    expect(pk(doc, 'instalment')).toEqual(['loan_no', 'instalment_no']);
  });

  it.each([[[LI, IP]], [[IP, LI, IP]]])('chains to a composite key (%s)', (order) => {
    const doc = order.reduce((d, rel) => {
      const next = run(d, setIdentifying(d, rel, true));
      expect(errors(next)).toEqual([]);
      return next;
    }, chain);
    expect([state(doc, LI), state(doc, IP)]).toEqual(['yes', 'yes']);
    expect(pk(doc, 'payment')!.sort()).toEqual(['instalment_no', 'loan_no', 'payment_no']);
    expect(pairs(doc, IP).sort()).toEqual(['instalment_no->instalment_no', 'loan_no->loan_no']);
  });

  it('a longer key travels down; with one key attribute no longer primary the link is partly on, and on completes it', () => {
    const below = on(chain, IP);
    const grown = on(below, LI);
    // Payment's key follows: its link was part of it before.
    expect(state(grown, IP)).toBe('yes');
    expect(pk(grown, 'payment')!.sort()).toEqual(['instalment_no', 'loan_no', 'payment_no']);
    const all = grown;
    const part = run(all, [{ op: 'updateAttribute', id: attrs(all, 'obj_payment')[0]!.id, unset: ['keyRole'] }]);
    expect(state(part, IP)).toBe('partly');
    expect(serialize(on(part, IP), modelKind)).toBe(serialize(all, modelKind));
    toggled(part, IP, false);
  });

  it('off only clears the key role: attributes, FK and column IDs stay, and on restores it', () => {
    const doc = on(chain, LI);
    const off = toggled(doc, LI, false);
    expect(setIdentifying(doc, LI, false)).toEqual([{ op: 'updateAttribute', id: attrs(doc, 'obj_instalment')[0]!.id, unset: ['keyRole'] }]);
    expect(cols(off, 'instalment')).toEqual(cols(doc, 'instalment'));
    expect(pairs(off, LI)).toEqual(['loan_no->loan_no']);
    expect(serialize(on(off, LI), modelKind)).toBe(serialize(doc, modelKind));
  });

  it('off releases what further down took its value from the key, and on takes it back', () => {
    const doc = on(on(chain, LI), IP);
    const off = toggled(doc, LI, false);
    expect(attrs(off, 'obj_payment').filter((a) => a.keyRole).map((a) => a.name)).toEqual(['Instalment no', 'Payment no']);
    expect(attrs(off, 'obj_payment')).toHaveLength(3);
    const again = on(off, LI);
    expect(serialize(again, modelKind)).toBe(serialize(doc, modelKind));
  });

  it('claims a plain attribute with the same name and type instead of adding one, and makes it not nullable', () => {
    const doc = run(chain, [{ op: 'addAttribute', objectId: 'obj_instalment', id: 'att_own', name: 'Loan no', logicalType: 'string', fields: { nullable: true } }]);
    const next = on(doc, LI);
    expect(attrs(next, 'obj_instalment')).toHaveLength(3);
    expect(attrs(next, 'obj_instalment').find((a) => a.id === 'att_own')).toMatchObject({ keyRole: 'primary', fkOf: { relationship: LI, attr: 'att_loan_no' } });
    expect(attrs(next, 'obj_instalment').find((a) => a.id === 'att_own')).not.toHaveProperty('nullable');
  });

  it('never claims the only key attribute of a 1:N child that happens to have the same name', () => {
    const ids = run(empty.doc, [object('Loan', [key('Id')]), object('Instalment', [key('Id')]), link('loan', 'instalment')]);
    const doc = on(ids, LI);
    expect(attrs(doc, 'obj_instalment').map((a) => a.name)).toEqual(['Loan Id', 'Id']);
    expect(pk(doc, 'instalment')).toHaveLength(2);
    const one = run(empty.doc, [object('Loan', [key('Id')]), object('Instalment', [key('Id')]), link('loan', 'instalment', 'has', { cardinality: '1:1' })]);
    expect(pk(on(one, LI), 'instalment')).toEqual(['id']);
  });

  it('absorbs a pinned column name, which the column keeps', () => {
    const doc = run(chain, [{ op: 'setPhysicalization', target: LI, physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_loan_no', name: 'loan_ref' }] } } }]);
    const next = on(doc, LI);
    expect(next.relationships.find((r) => r.id === LI)!.physicalization).toBeUndefined();
    expect(cols(next, 'instalment')).toEqual(cols(doc, 'instalment'));
    expect(pairs(next, LI)).toEqual(['loan_ref->loan_no']);
  });

  it.each([['identity', 'bigint'], ['uuid', 'uuid'], ['hash', 'string']] as const)('a parent with a surrogate key (%s) and no history keeps being referenced by it', (strategy, logicalType) => {
    const doc = on(run(chain, [{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', params: { surrogateKey: { strategy } } } }]), LI);
    expect(pairs(doc, LI)).toEqual(['loan_sk->loan_sk']);
    expect(attrs(doc, 'obj_instalment')[0]).toMatchObject({ logicalType, keyRole: 'primary', fkOf: { relationship: LI } });
    expect(doc.relationships.find((r) => r.id === LI)!.physicalization).toBeUndefined();
  });

  it.each([
    ['without', false, /pick one version of obj_loan, the current one or the one valid on a date/],
    ['with', true, /filter both tables to the same point in time/],
  ])('a parent with history and a child %s history: references the business key and explains the join', (_, versioned, join) => {
    const base = run(chain, [history('obj_loan'), ...(versioned ? [history('obj_instalment')] : [])]);
    const doc = on(base, LI);
    expect(doc.relationships.find((r) => r.id === LI)!.physicalization).toEqual({ params: { fkReferences: 'businessKey' } });
    expect(pairs(doc, LI)).toEqual(['loan_no->loan_no']);
    const [d, ...rest] = diags(doc);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ code: 'SCD2_FK_BUSINESS_KEY', severity: 'warning' });
    expect(d!.message).toMatch(join);
    expect(`${d!.message} ${d!.hint}`).not.toMatch(/surrogate/);
    // Off leaves the business-key reference, which the attribute names; the link is ordinary again, and so is the advice.
    const off = toggled(doc, LI, false);
    expect(off.relationships.find((r) => r.id === LI)!.physicalization).toEqual({ params: { fkReferences: 'businessKey' } });
    expect(diags(off)[0]!.hint).toMatch(/surrogate key/);
  });

  it('refuses a parent that keeps history and has no business key', () => {
    const doc = run(chain, [history('obj_loan'), { op: 'updateAttribute', id: 'att_loan_no', unset: ['keyRole'] }]);
    expect(identifyingBlocked(doc, LI)).toMatch(/^Loan keeps history but has no primary key attribute/);
    expect(setIdentifying(doc, LI, true)).toEqual([]);
  });

  it('history turned on for the parent afterwards: partly, with a fix, and on repairs it', () => {
    for (const doc of [on(chain, LI), on(run(chain, [{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } } }]), LI)]) {
      const later = run(doc, [history('obj_loan')]);
      expect(state(later, LI)).toBe('partly');
      expect(pairs(on(later, LI), LI)).toEqual(['loan_no->loan_no']);
    }
    const later = run(on(chain, LI), [history('obj_loan')]);
    const [d] = physicalize(later).diagnostics;
    expect(d).toMatchObject({ code: 'FK_ATTRIBUTE_INVALID', fixes: [{ title: 'Reference the primary-key attributes of obj_loan' }] });
    expect(state(run(later, d!.fixes![0]!.ops), LI)).toBe('yes');
  });

  describe('a parent that starts to keep history afterwards, with keepIdentifying (#296)', () => {
    /** One batch, checked like `on`: no errors, byte-exact undo. */
    const keeping = (doc: ModelDoc, ops: unknown[]): ModelDoc => {
      const r = applyOps(doc, [...(ops as ModelOp[]), ...keepIdentifying(doc, ops as ModelOp[])], modelKind);
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      expect(errors(r.doc)).toEqual([]);
      const back = applyOps(r.doc, r.inverse, modelKind);
      expect(back.ok && serialize(back.doc, modelKind)).toBe(serialize(doc, modelKind));
      return r.doc;
    };
    /** Without attribute ids, which follow the order things were added in. */
    const model = (doc: ModelDoc): string => {
      const names = new Map(doc.objects.flatMap((o) => o.attributes.map((a) => [a.id, `${o.name}.${a.name}`] as const)));
      return serialize({ ...doc, physical: [] }, modelKind).replace(/"(att_\w+)"/g, (_, id: string) => `"${names.get(id)}"`);
    };
    const sk = (strategy: string): unknown => ({ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', params: { surrogateKey: { strategy } } } });
    const all = run(chain, [link('loan', 'payment')]);

    it.each([
      ['no surrogate key', all, history('obj_loan')],
      ['a surrogate key', run(all, [sk('identity')]), history('obj_loan', { surrogateKey: { strategy: 'identity' } })],
      ['a hash key', run(all, [sk('hash')]), history('obj_loan', { surrogateKey: { strategy: 'hash' } })],
      ['a hash key, with mapped types', run(all, [{ op: 'updateSettings', set: { typeMapping: { databricks: { string: 'VARCHAR', uuid: 'CHAR(36)' } } } }, sk('hash')]), history('obj_loan', { surrogateKey: { strategy: 'hash' } })],
      ['a uuid key, with mapped types', run(all, [{ op: 'updateSettings', set: { typeMapping: { databricks: { string: 'VARCHAR', uuid: 'CHAR(36)' } } } }, sk('uuid')]), history('obj_loan', { surrogateKey: { strategy: 'uuid' } })],
      ['a surrogate key by the model setting', run(all, [{ op: 'updateSettings', set: { surrogateKey: { strategy: 'uuid' } } }]), history('obj_loan')],
    ])('gives the same model as the other order, also further down (%s before)', (_, base, turn) => {
      for (const rels of [[LI], [LI, IP], [IP, LI], [LI, IP, 'rel_loan_payment']]) {
        const all = (d: ModelDoc) => rels.reduce((x, r) => on(x, r), d);
        // Without the third link: its column would be shared, and so in the key, in one order only.
        const start = rels.length < 3 ? run(base, [{ op: 'removeRelationship', id: 'rel_loan_payment' }]) : base;
        const after = keeping(all(start), [turn]);
        expect(model(after)).toBe(model(all(run(start, [turn]))));
        for (const r of rels) expect(state(after, r)).toBe('yes');
        expect(pairs(after, LI)).toEqual(['loan_no->loan_no']);
      }
    });

    it('a middle parent, and both', () => {
      const linked = on(on(chain, LI), IP);
      for (const first of ['obj_loan', 'obj_instalment']) {
        const one = keeping(linked, [history(first)]);
        const two = keeping(one, [history(first === 'obj_loan' ? 'obj_instalment' : 'obj_loan')]);
        expect(model(two)).toBe(model(on(on(run(chain, [history('obj_loan'), history('obj_instalment')]), LI), IP)));
      }
    });

    it('adds nothing for an ordinary link, a parent without a primary key attribute, or history turned off', () => {
      expect(keepIdentifying(chain, [history('obj_loan')] as ModelOp[])).toEqual([]);
      const noKey = on(run(chain, [sk('identity'), { op: 'updateAttribute', id: 'att_loan_no', unset: ['keyRole'] }]), LI);
      expect(keepIdentifying(noKey, [history('obj_loan')] as ModelOp[])).toEqual([]);
      const kept = keeping(on(chain, LI), [history('obj_loan')]);
      expect(keepIdentifying(kept, [{ op: 'setPhysicalization', target: 'obj_loan', physicalization: null }])).toEqual([]);
    });

    it('keeps an attribute that held the surrogate key but says more than the gesture wrote', () => {
      const doc = on(run(chain, [sk('identity')]), LI);
      const described = run(doc, [{ op: 'updateAttribute', id: attrs(doc, 'obj_instalment')[0]!.id, set: { description: 'Used by the ledger.' } }]);
      expect(attrs(keeping(described, [history('obj_loan')]), 'obj_instalment').map((a) => a.name).sort()).toEqual(['Due on', 'Instalment no', 'Loan no', 'Loan sk'].map((n) => (n === 'Loan sk' ? 'loan sk' : n)).sort());
    });

    it.each(['subtype.rollup', 'subtype.split'])('a parent that is a kind (%s): history on the root, on the kind, or by becoming a kind', (pattern) => {
      const FEE = 'rel_bridging_loan_fee';
      const turn = (target: string, own = pattern): unknown => ({ op: 'setPhysicalization', target, physicalization: { pattern: own, history: 'scd2' } });
      const store = (params?: object): unknown => ({ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern, ...(params && { params }) } });
      const kind = run(chain, [object('Bridging loan', [], { fields: { supertype: 'obj_loan' } }), store(), object('Fee', [key('Fee no')]), link('bridging_loan', 'fee')]);
      const same = (base: ModelDoc, t: unknown) => {
        const after = keeping(on(base, FEE), [t]);
        expect(model(after)).toBe(model(on(run(base, [t]), FEE)));
        expect(pk(after, 'fee')).toEqual(['loan_no', 'fee_no']);
      };
      same(kind, turn('obj_loan'));
      if (pattern === 'subtype.split') same(kind, turn('obj_bridging_loan', '1:1'));
      same(run(kind, [store({ surrogateKey: { strategy: 'identity' } })]), { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern, history: 'scd2', params: { surrogateKey: { strategy: 'identity' } } } });
      // Its own key gives way to the one it now shares; what held it was the user's, so it stays, as a plain attribute.
      const alone = run(chain, [object('Bridging loan', [key('Bridging no')]), turn('obj_loan'), object('Fee', [key('Fee no')]), link('bridging_loan', 'fee')]);
      const became = keeping(on(alone, FEE), [{ op: 'updateObject', id: 'obj_bridging_loan', set: { supertype: 'obj_loan' } }]);
      expect(state(became, FEE)).toBe('yes');
      expect(pk(became, 'fee')).toEqual(['loan_no', 'fee_no']);
      expect(attrs(became, 'obj_fee').find((a) => a.name === 'Bridging no')).toEqual({ id: expect.any(String), name: 'Bridging no', logicalType: 'integer' });
    });
  });

  it('names a child key that an attribute further down left out, now that there is more than one', () => {
    const doc = run(on(chain, IP), [{ op: 'updateAttribute', id: attrs(on(chain, IP), 'obj_payment')[0]!.id, set: { fkOf: { relationship: IP } } }]);
    expect(errors(doc)).toEqual([]);
    on(doc, LI);
  });

  it('a link that shares its column with another one: the column is in the key for both', () => {
    const both = run(chain, [link('loan', 'payment')]);
    const doc = on(on(both, LI), IP);
    expect(state(doc, 'rel_loan_payment')).toBe('yes');
    expect(setIdentifying(doc, 'rel_loan_payment', true)).toEqual([{ op: 'updateRelationship', id: 'rel_loan_payment', set: { toOptional: false } }]);
    expect(state(toggled(doc, 'rel_loan_payment', false), IP)).toBe('partly');
  });

  it('two links to one parent: turning one on changes no column of the other', () => {
    const two = run(chain, [link('loan', 'instalment', 'refinances')]);
    const doc = on(two, LI);
    // Column IDs may move; a migration follows a column by its link and name.
    const named = (d: ModelDoc) => [LI, `${LI}_refinances`].map((r) => pairs(d, r));
    expect(named(doc)).toEqual([['has_loan_no->loan_no'], ['refinances_loan_no->loan_no']]);
    expect(named(doc)).toEqual(named(two));
    expect(state(doc, `${LI}_refinances`)).toBe('no');
    expect(named(on(doc, `${LI}_refinances`))).toEqual(named(two));
  });

  it('says why it cannot be on, by name', () => {
    const doc = run(on(chain, LI), [
      object('Customer', [key('Customer no')]),
      object('Idea', [], { layers: ['conceptual'] }),
      object('Note', [{ name: 'Text', logicalType: 'string' }]),
      object('Late payment', [], { fields: { supertype: 'obj_payment' } }),
      { op: 'setPhysicalization', target: 'obj_payment', physicalization: { pattern: 'subtype.split' } },
      link('customer', 'loan', 'owes', { cardinality: 'M:N' }),
      link('idea', 'loan'),
      link('note', 'loan'),
      link('customer', 'late_payment'),
      link('instalment', 'loan', 'closes'),
      link('loan', 'loan', 'replaces'),
    ]);
    const why = Object.fromEntries(doc.relationships.map((r) => [r.id, identifyingBlocked(doc, r.id)]).filter(([, w]) => w));
    expect(why).toEqual({
      rel_customer_loan_owes: "A table of its own links Customer and Loan, so neither holds the other's key.",
      rel_idea_loan: 'Idea is not on the logical layer, so it has no table and no key.',
      rel_note_loan: 'Note has no key yet. Give it a primary key attribute first.',
      rel_customer_late_payment: "Late payment is a kind of Payment, so it already has Payment's key.",
      rel_instalment_loan_closes: "Instalment's key comes from Loan, so Loan's key cannot come from Instalment.",
      rel_loan_loan_replaces: "Loan is linked to itself, and a row's key cannot come from another row's key.",
    });
    expect(state(doc, 'rel_customer_loan_owes')).toBe('no');
  });

  it('a child of a kind takes the key of the root, under either way of storing kinds', () => {
    for (const pattern of ['subtype.rollup', 'subtype.split']) {
      const doc = on(run(chain, [object('Bridging loan', [], { fields: { supertype: 'obj_loan' } }), { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern } }, object('Fee', [key('Fee no')]), link('bridging_loan', 'fee')]), 'rel_bridging_loan_fee');
      expect(pk(doc, 'fee')).toEqual(['loan_no', 'fee_no']);
    }
  });
});
