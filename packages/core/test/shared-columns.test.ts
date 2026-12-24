import { readFileSync } from 'node:fs';
import type { ModelDoc, PhysicalObject } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyModelText, createRegistryView, load, modelKind, physicalize, registryKind, serialize, type RegistryView } from '../src/index.js';
import { drivenBy, fkMappings } from '../src/query/index.js';

const fx = (name: string): string => readFileSync(new URL(`fixtures/physicalize/${name}`, import.meta.url), 'utf8');
const doc = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
type Rel = ModelDoc['relationships'][number];
type Obj = ModelDoc['objects'][number];
type Attr = Obj['attributes'][number];

// Payment belongs to a Loan and settles an Instalment, whose key holds the loan.
const base = doc(fx('payments.model.json'));
const only = (m: ModelDoc, ...ids: string[]): ModelDoc => ({ ...m, relationships: m.relationships.filter((r) => ids.includes(r.id)) });
const without = (m: ModelDoc, id: string): ModelDoc => ({ ...m, relationships: m.relationships.filter((r) => r.id !== id) });
const plus = (m: ModelDoc, ...rels: (Pick<Rel, 'id' | 'name' | 'from' | 'to'> & Partial<Rel>)[]): ModelDoc => ({ ...m, relationships: [...m.relationships, ...rels.map((r) => ({ cardinality: '1:N' as const, ...r }))] });
const pin = (m: ModelDoc, id: string, ...pins: { end?: 'from' | 'to'; attr?: string; name: string }[]): ModelDoc => ({
  ...m,
  relationships: m.relationships.map((r) => (r.id === id ? { ...r, physicalization: { params: { fkColumns: pins.map((p) => ({ end: 'from' as const, ...p })) } } } : r)),
});
const attrs = (m: ModelDoc, objectId: string, ...more: Attr[]): ModelDoc => ({ ...m, objects: m.objects.map((o) => (o.id === objectId ? { ...o, attributes: [...o.attributes, ...more] } : o)) });

const table = (m: ModelDoc, name: string, registry?: RegistryView): PhysicalObject => physicalize(m, registry).physical.find((t) => t.name === name)!;
/** `<name>[ NOT NULL] = <id>` per FK column. */
const fkCols = (m: ModelDoc, name = 'payment', registry?: RegistryView): string[] =>
  table(m, name, registry).columns.filter((c) => c.role === 'foreignKey').map((c) => `${c.name}${c.nullable ? '' : ' NOT NULL'} = ${c.id}`);
/** `<relationship>(<columns>) -> <table>(<columns>)`; throws when a reference dangles. */
const fks = (m: ModelDoc, name = 'payment'): string[] => {
  const { physical } = physicalize(m);
  const names = (t: PhysicalObject, ids: readonly string[]): string => ids.map((id) => t.columns.find((c) => c.id === id)!.name).join(', ');
  const t = physical.find((x) => x.name === name)!;
  return (t.foreignKeys ?? []).map((f) => {
    const to = physical.find((x) => x.id === f.references.table)!;
    return `${f.realizes}(${names(t, f.columns)}) -> ${to.name}(${names(to, f.references.columns)})`;
  });
};
const problems = (m: ModelDoc, registry?: RegistryView): string[] => physicalize(m, registry).diagnostics.map((d) => d.code);
const second = { id: 'rel_a_refinanced', name: 'refinances', from: 'obj_loan', to: 'obj_payment' };
const replacement = { id: 'rel_replacement', name: 'replaces', from: 'obj_instalment', to: 'obj_payment' };

describe('FK columns that would share a name (D75, #217)', () => {
  it('one column when both links carry the same key of different parents; NOT NULL when either requires it', () => {
    expect(problems(base)).toEqual([]);
    expect(fkCols(base)).toEqual(['loan_id NOT NULL = col_payment__loan_id', 'instalment_no = col_payment__instalment_no']);
    expect(fks(base)).toEqual(['rel_instalment_payment(loan_id, instalment_no) -> instalment(loan_id, instalment_no)', 'rel_loan_payment(loan_id) -> loan(loan_id)']);
  });

  it('the shared column has the same ID and name with both links or either one', () => {
    const id = (m: ModelDoc): string => table(m, 'payment').columns.find((c) => c.name === 'loan_id')!.id;
    expect([base, without(base, 'rel_loan_payment'), without(base, 'rel_instalment_payment')].map(id)).toEqual(Array(3).fill('col_payment__loan_id'));
  });

  it('two links to the same parent are each named from the link, in any array order', () => {
    const m = plus(without(base, 'rel_instalment_payment'), second);
    expect(problems(m)).toEqual([]);
    expect(fkCols(m)).toEqual(['refinances_loan_id = col_payment__a_refinanced_loan_id', 'receives_loan_id NOT NULL = col_payment__loan_payment_loan_id']);
    const shuffled = { ...m, relationships: [...m.relationships].reverse(), objects: [...m.objects].reverse() };
    expect(physicalize(shuffled).physical).toEqual(physicalize(m).physical);
  });

  it('renaming the link renames its column but keeps the ID', () => {
    const m = plus(without(base, 'rel_instalment_payment'), { ...second, name: 'rolls over' });
    expect(fkCols(m)[0]).toBe('rolls_over_loan_id = col_payment__a_refinanced_loan_id');
  });

  it('links that also share a name fall back to the link ID', () => {
    const m = plus(without(base, 'rel_instalment_payment'), { ...second, name: 'receives' });
    expect(problems(m)).toEqual([]);
    expect(fkCols(m).map((c) => c.split(' ')[0])).toEqual(['a_refinanced_loan_id', 'loan_payment_loan_id']);
  });

  it('three or more: when any two cannot share, none do', () => {
    const m = plus(base, replacement);
    expect(problems(m)).toEqual([]);
    expect(fks(m)).toEqual([
      'rel_instalment_payment(is_settled_by_loan_id, is_settled_by_instalment_no) -> instalment(loan_id, instalment_no)',
      'rel_loan_payment(receives_loan_id) -> loan(loan_id)',
      'rel_replacement(replaces_loan_id, replaces_instalment_no) -> instalment(loan_id, instalment_no)',
    ]);
  });

  it('different keys that happen to have one name are never shared', () => {
    const branch: Obj = { id: 'obj_branch', name: 'Branch', layers: ['logical'], attributes: [{ id: 'att_code', name: 'Loan id', logicalType: 'string', keyRole: 'primary', nullable: false }] };
    const m = plus({ ...without(base, 'rel_instalment_payment'), objects: [...base.objects, branch] }, { id: 'rel_branch', name: 'taken at', from: branch.id, to: 'obj_payment' });
    expect(problems(m)).toEqual([]);
    expect(fkCols(m).map((c) => c.split(' ')[0])).toEqual(['taken_at_loan_id', 'receives_loan_id']);
  });

  it('a pin splits a column that would be shared', () => {
    const m = pin(base, 'rel_loan_payment', { attr: 'att_loan_id', name: 'booked_loan_id' });
    expect(problems(m)).toEqual([]);
    expect(fks(m)).toEqual(['rel_instalment_payment(loan_id, instalment_no) -> instalment(loan_id, instalment_no)', 'rel_loan_payment(booked_loan_id) -> loan(loan_id)']);
  });

  it('pinning one of two links to the plain name keeps its column, whichever ID sorts first; the other stays named from its link', () => {
    const alone = without(base, 'rel_instalment_payment');
    for (const id of ['rel_a_refinanced', 'rel_z_refinanced']) {
      const m = pin(plus(alone, { ...second, id }), 'rel_loan_payment', { attr: 'att_loan_id', name: 'loan_id' });
      expect(problems(m)).toEqual([]);
      expect(fkCols(m).sort()).toEqual([fkCols(alone)[0], `refinances_loan_id = col_payment__${id.slice(4)}_loan_id`].sort());
    }
  });

  it('pinning two links to one name shares it even for the same parent, as long as the FKs still differ', () => {
    const same = [{ attr: 'att_instalment_loan_id', name: 'loan_id' }];
    const m = pin(pin(plus(base, replacement), 'rel_instalment_payment', ...same), 'rel_replacement', ...same);
    expect(problems(m)).toEqual([]);
    // The undeclared loan link joins them, since its parent is another object.
    expect(fks(m)).toEqual([
      'rel_instalment_payment(loan_id, is_settled_by_instalment_no) -> instalment(loan_id, instalment_no)',
      'rel_loan_payment(loan_id) -> loan(loan_id)',
      'rel_replacement(loan_id, replaces_instalment_no) -> instalment(loan_id, instalment_no)',
    ]);
  });

  it('two whole FKs pinned to the same columns are an error, and so are pins that join different keys', () => {
    const one = [{ attr: 'att_loan_id', name: 'loan_id' }];
    const twice = pin(pin(plus(without(base, 'rel_instalment_payment'), second), 'rel_loan_payment', ...one), 'rel_a_refinanced', ...one);
    const [d, ...rest] = physicalize(twice).diagnostics;
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ code: 'NAMING_VIOLATION', path: '/relationships/1', objectId: 'rel_loan_payment', message: expect.stringContaining('for the same parent') });
    const other = pin(base, 'rel_instalment_payment', { attr: 'att_instalment_loan_id', name: 'x' }, { attr: 'att_instalment_no', name: 'loan_id' });
    expect(problems(pin(other, 'rel_loan_payment', ...one))).toEqual(['NAMING_VIOLATION']);
  });

  it('an undeclared column joins a declared one, whose attribute it keeps', () => {
    const m = attrs(base, 'obj_payment', { id: 'att_payment_loan', name: 'Loan id', logicalType: 'string', fkOf: { relationship: 'rel_loan_payment', attr: 'att_loan_id' } });
    expect(problems(m)).toEqual([]);
    expect(fks(m)).toEqual(fks(base));
    expect(table(m, 'payment').columns.filter((c) => c.name === 'loan_id')).toEqual([{ id: 'col_payment__loan_id', name: 'loan_id', physicalType: 'STRING', nullable: false, realizes: 'att_payment_loan', role: 'foreignKey' }]);
    // Declared for one of two links to the loan: the other cannot join it.
    expect(fkCols(plus(without(m, 'rel_instalment_payment'), second)).map((c) => c.split(' ')[0]).sort()).toEqual(['loan_id', 'refinances_loan_id']);
  });

  it('FKs onto a table whose declared columns get new IDs follow them', () => {
    // Payment is keyed by its loan; a second link to the loan and a child of Payment, with IDs in every order.
    const key: Attr = { id: 'att_payment_loan', name: 'Loan id', logicalType: 'string', keyRole: 'primary', nullable: false, fkOf: { relationship: 'rel_loan_payment', attr: 'att_loan_id' } };
    const receipt: Obj = { id: 'obj_receipt', name: 'Receipt', layers: ['logical'], attributes: [{ id: 'att_receipt_id', name: 'Receipt id', logicalType: 'string', keyRole: 'primary', nullable: false }] };
    for (const child of ['rel_a', 'rel_z'])
      for (const again of ['rel_b', 'rel_y']) {
        const m = plus({ ...attrs(base, 'obj_payment', key), objects: [...attrs(base, 'obj_payment', key).objects, receipt] }, { ...second, id: again }, { id: child, name: 'has', from: 'obj_payment', to: receipt.id });
        expect(problems(m)).toEqual([]);
        expect(fks(m, 'receipt')).toEqual([`${child}(payment_id, loan_id) -> payment(payment_id, loan_id)`]);
        expect(table(m, 'payment').primaryKey).toEqual(['col_payment__payment_id', 'col_payment__loan_id']);
      }
  });

  it('link tables: from and to for an object linked to itself, the object names when keys clash, one column when the key is shared', () => {
    const self = plus(base, { id: 'rel_related', name: 'related loans', from: 'obj_loan', to: 'obj_loan', cardinality: 'M:N' });
    expect(problems(self)).toEqual([]);
    expect(fkCols(self, 'related_loans')).toEqual(['from_loan_id NOT NULL = col_related__from_loan_id', 'to_loan_id NOT NULL = col_related__to_loan_id']);
    expect(table(self, 'related_loans').primaryKey).toEqual(['col_related__from_loan_id', 'col_related__to_loan_id']);

    const idOf = (o: string, name: string): Obj => ({ id: `obj_${o}`, name, layers: ['logical'], attributes: [{ id: `att_${o}_id`, name: 'Id', logicalType: 'string', keyRole: 'primary', nullable: false }] });
    const ids = plus({ ...base, objects: [...base.objects, idOf('borrower', 'Borrower'), idOf('product', 'Product')] }, { id: 'rel_offers', name: 'offers', from: 'obj_borrower', to: 'obj_product', cardinality: 'M:N' });
    expect(problems(ids)).toEqual([]);
    expect(fkCols(ids, 'offers').map((c) => c.split(' ')[0])).toEqual(['borrower_id', 'product_id']);

    const lien: Obj = { id: 'obj_lien', name: 'Lien', layers: ['logical'], attributes: [{ id: 'att_lien_loan', name: 'Loan id', logicalType: 'string', keyRole: 'primary', nullable: false, fkOf: { relationship: 'rel_lien', attr: 'att_loan_id' } }, { id: 'att_lien_no', name: 'Lien no', logicalType: 'integer', keyRole: 'primary', nullable: false }] };
    const shared = plus({ ...base, objects: [...base.objects, lien] }, { id: 'rel_lien', name: 'secured by', from: 'obj_loan', to: 'obj_lien' }, { id: 'rel_covers', name: 'covers', from: 'obj_lien', to: 'obj_instalment', cardinality: 'M:N' });
    expect(problems(shared)).toEqual([]);
    expect(table(shared, 'covers').primaryKey).toEqual(['col_covers__loan_id', 'col_covers__lien_no', 'col_covers__instalment_no']);
  });

  describe('an object linked to itself: the column is named from the link (#267)', () => {
    const loans = only(base);
    const loan = (m: ModelDoc): string[] => fkCols(m, 'loan');
    const refinances = { id: 'rel_refinances', name: 'refinances', from: 'obj_loan', to: 'obj_loan' };
    const store = (m: ModelDoc, id: string, physicalization: NonNullable<Obj['physicalization']>): ModelDoc => ({ ...m, objects: m.objects.map((o) => (o.id === id ? { ...o, physicalization } : o)) });

    it('by default; a pin or a declared attribute still names it, and a pin on the key name is a clash', () => {
      const m = plus(loans, refinances);
      expect(problems(m)).toEqual([]);
      expect(loan(m)).toEqual(['refinances_loan_id = col_loan__refinances_loan_id']);
      expect(fks(m, 'loan')).toEqual(['rel_refinances(refinances_loan_id) -> loan(loan_id)']);
      expect(fkMappings(m).get('rel_refinances')!.ends[0]!.pairs.map((p) => p.name)).toEqual([{ kind: 'role' }]);
      expect(loan(pin(m, 'rel_refinances', { attr: 'att_loan_id', name: 'earlier_loan_id' })).map((c) => c.split(' ')[0])).toEqual(['earlier_loan_id']);
      expect(loan(attrs(m, 'obj_loan', { id: 'att_earlier', name: 'Earlier loan', logicalType: 'string', fkOf: { relationship: 'rel_refinances' } })).map((c) => c.split(' ')[0])).toEqual(['earlier_loan']);
      const { diagnostics } = physicalize(pin(m, 'rel_refinances', { attr: 'att_loan_id', name: 'loan_id' }));
      expect(diagnostics).toMatchObject([{ code: 'NAMING_VIOLATION', hint: expect.stringContaining('Foreign key column names on the relationship') }]);
      expect(diagnostics[0]!.fixes ?? []).toEqual([]); // the row's own key is never the foreign key
    });

    it('two such links get a column each, by name or by ID when the names are equal, in any order', () => {
      const cols = (...names: string[]): string[] => {
        const rels = names.map((name, i) => ({ ...refinances, id: ['rel_refinances', 'rel_tops_up'][i]!, name }));
        const [a, b] = [plus(loans, ...rels), plus(loans, ...[...rels].reverse())].map((m) => {
          expect(problems(m)).toEqual([]);
          return loan(m);
        });
        expect(a).toEqual(b);
        return a!.map((c) => c.split(' ')[0]!);
      };
      expect(cols('refinances', 'replaces')).toEqual(['refinances_loan_id', 'replaces_loan_id']);
      expect(cols('replaces', 'replaces')).toEqual(['refinances_loan_id', 'tops_up_loan_id']);
    });

    it('a composite key: every column, also the part inherited from another parent, unless an attribute says it is shared', () => {
      const m = plus(only(base, 'rel_loan_instalment'), { ...refinances, id: 'rel_replaces', name: 'replaces', from: 'obj_instalment', to: 'obj_instalment' });
      expect(problems(m)).toEqual([]);
      expect(fks(m, 'instalment')).toContain('rel_replaces(replaces_loan_id, replaces_instalment_no) -> instalment(loan_id, instalment_no)');
      const employee = doc(fx('employee.model.json'));
      const half = { ...employee, objects: employee.objects.map((o) => ({ ...o, attributes: o.attributes.filter((a) => a.id !== 'att_manager_no') })) };
      expect(problems(half)).toEqual([]);
      expect(fks(half, 'employee')).toEqual(['rel_manages(org_id, manages_employee_no) -> employee(org_id, employee_no)']);
    });

    it.each([
      ['a surrogate key', { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } }],
      ['history', { pattern: '1:1', history: 'scd2' }],
      ['kinds', { pattern: 'subtype.split', params: { surrogateKey: { strategy: 'identity' } } }],
    ] as const)('an object with %s references its surrogate key', (_, physicalization) => {
      const m = store(plus(loans, refinances), 'obj_loan', physicalization);
      const alone = problems(store(loans, 'obj_loan', physicalization));
      expect(problems(m).filter((c) => !alone.includes(c))).toEqual([]);
      expect(fks(m, 'loan')).toEqual(['rel_refinances(refinances_loan_sk) -> loan(loan_sk)']);
    });

    it('an attribute that already has the name is offered as the foreign key', () => {
      const m = attrs(plus(loans, refinances), 'obj_loan', { id: 'att_refinances', name: 'Refinances loan id', logicalType: 'string' });
      const [d, ...rest] = physicalize(m).diagnostics;
      expect(rest).toEqual([]);
      expect(d).toMatchObject({ code: 'NAMING_VIOLATION', fixes: [{ title: 'Make att_refinances the foreign key of rel_refinances' }] });
    });
  });

  describe('a link within one tree of kinds: a column that would take the own key\'s name is named from the link (#284)', () => {
    const kindOf = (id: string, name: string, supertype: string): Obj => ({ id: `obj_${id}`, name, layers: ['logical'], supertype, attributes: [{ id: `att_${id}_x`, name: `${name} note`, logicalType: 'string' }] });
    const tree = (physicalization?: Obj['physicalization'], loan = base): ModelDoc => ({
      ...only(loan),
      objects: [...loan.objects.filter((o) => o.id === 'obj_loan').map((o) => ({ ...o, ...(physicalization && { physicalization }) })), kindOf('mortgage', 'Mortgage', 'obj_loan'), kindOf('offset', 'Offset mortgage', 'obj_mortgage'), kindOf('car', 'Car loan', 'obj_loan')],
    });
    const link = (from: string, to: string) => ({ id: 'rel_replaces', name: 'replaces', from: `obj_${from}`, to: `obj_${to}` });
    const pairs = [['loan', 'mortgage'], ['mortgage', 'loan'], ['loan', 'offset'], ['offset', 'loan'], ['mortgage', 'offset'], ['offset', 'mortgage'], ['mortgage', 'car']] as const;
    const columns = (m: ModelDoc): string[] => fkMappings(m).get('rel_replaces')!.ends[0]!.pairs.map((p) => p.column);

    it.each([undefined, { pattern: 'subtype.split' }, { pattern: 'subtype.rollup' }, { pattern: 'subtype.split', params: { surrogateKey: { strategy: 'identity' } } }, { pattern: 'subtype.rollup', params: { surrogateKey: { strategy: 'identity' } } }, { pattern: 'subtype.rollup', history: 'scd2' }] as const)('either direction, any level, two kinds of one parent: %j', (p) => {
      const alone = problems(tree(p));
      for (const [from, to] of pairs) {
        const m = plus(tree(p), link(from, to));
        expect(problems(m).filter((c) => !alone.includes(c))).toEqual([]);
        expect(columns(m)).toEqual([p && ('history' in p || 'params' in p) ? 'replaces_loan_sk' : 'replaces_loan_id']);
      }
    });

    it('a name that does not clash stays: a kind with history has a key of its own', () => {
      const m = tree();
      const versioned = { ...m, objects: m.objects.map((o) => (o.id === 'obj_mortgage' ? { ...o, physicalization: { pattern: '1:1' as const, history: 'scd2' as const } } : o)) };
      expect(columns(plus(versioned, link('mortgage', 'loan')))).toEqual(['mortgage_sk']);
    });

    it('a parent set to 1:1, whose kinds have keys of their own: the same, and declaring the key as the foreign key still wins', () => {
      const keyed = (name: string, fkOf?: Attr['fkOf']): ModelDoc =>
        plus(attrs(tree({ pattern: '1:1' }), 'obj_mortgage', { id: 'att_mortgage_key', name, logicalType: 'string', keyRole: 'primary', nullable: false, ...(fkOf && { fkOf }) }), link('loan', 'mortgage'));
      const sound = (m: ModelDoc): string[] => problems(m).filter((c) => c !== 'TABLE_NO_PRIMARY_KEY'); // the other kinds have no key
      const clash = keyed('Loan id');
      expect(sound(clash)).toEqual([]);
      expect(fks(clash, 'mortgage')).toEqual(['rel_replaces(replaces_loan_id) -> loan(loan_id)']);
      const declared = keyed('Loan id', { relationship: 'rel_replaces', attr: 'att_loan_id' });
      expect(sound(declared)).toEqual([]);
      expect(fks(declared, 'mortgage')).toEqual(['rel_replaces(loan_id) -> loan(loan_id)']);
      expect(table(declared, 'mortgage').columns.map((c) => c.name)).toEqual(['mortgage_note', 'loan_id']);
      const plain = keyed('Mortgage id');
      expect(sound(plain)).toEqual([]);
      expect(fks(plain, 'mortgage')).toEqual(['rel_replaces(loan_id) -> loan(loan_id)']);
    });

    it.each(['subtype.split', 'subtype.rollup'] as const)('a composite key is named whole, and a link beside it keeps its name: %s', (pattern) => {
      // Loan is keyed by its branch (inherited) and a number; the branch column stays with the branch.
      const branch: Obj = { id: 'obj_branch', name: 'Branch', layers: ['logical'], attributes: [{ id: 'att_branch_no', name: 'Branch no', logicalType: 'integer', keyRole: 'primary', nullable: false }] };
      const key: Attr = { id: 'att_loan_branch', name: 'Branch no', logicalType: 'integer', keyRole: 'primary', nullable: false, fkOf: { relationship: 'rel_branch' } };
      const t = attrs(tree({ pattern }), 'obj_loan', key);
      const m = plus({ ...t, objects: [...t.objects, branch] }, { id: 'rel_branch', name: 'books', from: branch.id, to: 'obj_loan' }, link('mortgage', 'loan'));
      expect(problems(m)).toEqual([]);
      expect(fks(m, 'loan')).toEqual(expect.arrayContaining(['rel_branch(branch_no) -> branch(branch_no)', expect.stringMatching(/^rel_replaces\(replaces_loan_id, replaces_branch_no\)/)]));
    });

    it.each(['subtype.split', 'subtype.rollup'] as const)('a pin or a declared attribute still names it, and the own key is never offered as the foreign key: %s', (pattern) => {
      const m = plus(tree({ pattern }), link('mortgage', 'loan'));
      expect(columns(pin(m, 'rel_replaces', { attr: 'att_loan_id', name: 'earlier_loan_id' }))).toEqual(['earlier_loan_id']);
      expect(columns(attrs(m, 'obj_loan', { id: 'att_earlier', name: 'Earlier loan', logicalType: 'string', fkOf: { relationship: 'rel_replaces' } }))).toEqual(['earlier_loan']);
      const { diagnostics } = physicalize(pin(m, 'rel_replaces', { attr: 'att_loan_id', name: 'loan_id' }));
      expect(diagnostics.map((d) => [d.code, d.fixes ?? []])).toEqual([['NAMING_VIOLATION', []]]);
      // An attribute that already has the generated name is offered, the key is not.
      const taken = physicalize(attrs(m, 'obj_loan', { id: 'att_replaces', name: 'Replaces loan id', logicalType: 'string' })).diagnostics;
      expect(taken.map((d) => d.fixes?.map((f) => f.title))).toEqual([['Make att_replaces the foreign key of rel_replaces']]);
    });
  });

  it.each(['identity', undefined] as const)('a kind stored in its own table counts as its root: both hold one row’s key (surrogate key: %s)', (strategy) => {
    const kind: Obj = { id: 'obj_mortgage', name: 'Mortgage', layers: ['logical'], supertype: 'obj_loan', attributes: [{ id: 'att_property', name: 'Property', logicalType: 'string' }] };
    const loan = base.objects.map((o) => (o.id === 'obj_loan' ? { ...o, physicalization: { pattern: 'subtype.split' as const, ...(strategy && { params: { surrogateKey: { strategy } } }) } } : o)).filter((o) => o.id !== 'obj_instalment');
    const m = plus({ ...only(base, 'rel_loan_payment'), objects: [...loan, kind] }, { id: 'rel_mortgage', name: 'pays off', from: kind.id, to: 'obj_payment' });
    const col = strategy ? 'loan_sk' : 'loan_id';
    expect(problems(m)).toEqual([]);
    expect(fkCols(m).map((c) => c.split(' ')[0])).toEqual([`receives_${col}`, `pays_off_${col}`]);
    // A link from the root to the kind cannot take over the kind's own key column.
    const inner = plus(m, { id: 'rel_inner', name: 'backs', from: 'obj_loan', to: kind.id });
    expect(problems(inner)).toEqual([]);
    expect(fkCols(inner, 'mortgage').map((c) => c.split(' ')[0]).sort()).toEqual([`backs_${col}`, col].sort());
  });

  it('registry links follow the same rules', () => {
    const customer = doc(fx('customer.model.json'));
    const reg = load(fx('registry.json'), registryKind);
    if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
    const link = (id: string, relationship: string) => ({ ...reg.doc.links[0]!, id, relationship, from: 'payments:obj_loan', to: 'payments:obj_payment', cardinality: '1:N' as const, physicalization: { owner: 'payments' } });
    const v = (...links: ReturnType<typeof link>[]) => createRegistryView({ ...reg.doc, models: [reg.doc.models[0]!, { id: 'payments', path: 'payments.model.json' }], links }, new Map([['customer', customer], ['payments', base]]));
    const m = only(base, 'rel_loan_instalment', 'rel_loan_payment');
    expect(problems(m, v(link('lnk_audits', 'audits')))).toEqual([]);
    expect(fkCols(m, 'payment', v(link('lnk_audits', 'audits'))).map((c) => c.split(' ')[0])).toEqual(['receives_loan_id', 'audits_loan_id']);
  });

  it('terminates on a key inherited in a loop, with one origin wherever it starts', () => {
    // Loan's key comes from Instalment, whose loan comes from Loan; Payment links to both.
    const m = plus({ ...base, objects: base.objects.map((o) => (o.id === 'obj_loan' ? { ...o, attributes: o.attributes.map((a) => ({ ...a, fkOf: { relationship: 'rel_back', attr: 'att_instalment_loan_id' } })) } : o)) }, { id: 'rel_back', name: 'back', from: 'obj_instalment', to: 'obj_loan' });
    expect(problems(m)).toEqual(['FK_ATTRIBUTE_LOOP']);
    expect(fks(m)).toEqual(fks(base));
  });

  it('a plain attribute of the same name is still an error, with a fix that declares it', () => {
    const m = attrs(without(base, 'rel_instalment_payment'), 'obj_payment', { id: 'att_payment_loan', name: 'Loan id', logicalType: 'string' });
    const [d] = physicalize(m).diagnostics;
    expect(d).toMatchObject({ code: 'NAMING_VIOLATION', fixes: [{ ops: [{ op: 'updateAttribute', id: 'att_payment_loan', set: { fkOf: { relationship: 'rel_loan_payment', attr: 'att_loan_id' } } }] }] });
    const fixed = applyModelText(serialize(m, modelKind), d!.fixes![0]!.ops, {}, 'required');
    expect(fixed).toMatchObject({ ok: true, physicalized: true });
    // Not offered where it could not work: another type.
    const date = attrs(without(base, 'rel_instalment_payment'), 'obj_payment', { id: 'att_payment_loan', name: 'Loan id', logicalType: 'date' });
    expect(physicalize(date).diagnostics[0]).toMatchObject({ code: 'NAMING_VIOLATION' });
    expect(physicalize(date).diagnostics[0]!.fixes ?? []).toEqual([]);
  });

  it('fkMappings and drivenBy say which links share a column and which names come from the link', () => {
    const names = (m: ModelDoc, id: string) => fkMappings(m).get(id)!.ends[0]!.pairs.map((p) => p.name);
    expect(names(base, 'rel_loan_payment')).toEqual([{ kind: 'shared', with: ['rel_instalment_payment'] }]);
    expect(names(base, 'rel_instalment_payment')).toEqual([{ kind: 'shared', with: ['rel_loan_payment'] }, { kind: 'derived' }]);
    expect(names(plus(base, replacement), 'rel_replacement')).toEqual([{ kind: 'role' }, { kind: 'role' }]);
    const m = { ...base, physical: physicalize(base).physical };
    expect(drivenBy(m, 'col_payment__loan_id')!.sources.map((s) => s.id)).toEqual(['rel_instalment_payment', 'rel_loan_payment']);
  });
});
