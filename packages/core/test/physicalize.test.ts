import { readFileSync } from 'node:fs';
import type { ModelDoc, PhysicalObject } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import {
  ENGINE_VERSION,
  applyModelText,
  applyOps,
  applyText,
  createRegistryView,
  load,
  modelKind,
  physicalize,
  physicalizeText,
  registryKind,
  layoutOnly,
  serialize,
  validateText,
  type DocumentKind,
  type RegistryView,
} from '../src/index.js';
import { physicalName, tableName } from '../src/physicalize/naming.js';
import { fkMappings } from '../src/query/index.js';

const fx = (f: string): string => readFileSync(new URL(`./fixtures/physicalize/${f}`, import.meta.url), 'utf8');
const customerText = fx('customer.model.json');
const productText = fx('product.model.json');

function doc(text: string): ModelDoc {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
  return r.doc;
}

function view(texts: { customer?: string; product?: string } = {}): RegistryView {
  const reg = load(fx('registry.json'), registryKind);
  if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
  return createRegistryView(reg.doc, new Map([['customer', doc(texts.customer ?? customerText)], ['product', doc(texts.product ?? productText)]]));
}

// Canonical text for one table: sorted keys, columns in generated order.
const tableKind = { sectionOrder: [], collections: [], normalize: (x: unknown) => x } as unknown as DocumentKind<PhysicalObject, never>;
const table = (tables: readonly PhysicalObject[], id: string): string => {
  const t = tables.find((x) => x.id === id);
  if (!t) throw new Error(`no ${id}`);
  return serialize(t, tableKind);
};
const codes = (text: string, registry?: RegistryView): { code: string; path: string; objectId: string | null }[] =>
  validateText('model', text, { gate: 'check', registry }).map(({ code, path, objectId }) => ({ code, path, objectId }));

describe('physicalize', () => {
  const customer = physicalize(doc(customerText), view());

  it('matches goldens for the customer-address bridge, customer scd2 and the cross-model holds bridge', () => {
    expect(customer.diagnostics).toEqual([]);
    expectGolden(import.meta.url, 'physical.bridge.customer-address.json', table(customer.physical, 'tbl_customer_address'));
    expectGolden(import.meta.url, 'physical.scd2.customer.json', table(customer.physical, 'tbl_customer'));
    expectGolden(import.meta.url, 'physical.bridge.holds.json', table(customer.physical, 'tbl_holds'));
  });

  it('skips conceptual-only objects and sorts output by ID', () => {
    expect(customer.physical.map((t) => t.id)).toEqual(['tbl_address', 'tbl_customer', 'tbl_customer_address', 'tbl_holds']);
  });

  it('derives FK columns from a 1:N relationship onto the many side (D43)', () => {
    const loan = physicalize(doc(productText), view()).physical.find((t) => t.id === 'tbl_loan');
    // Right after the primary key (#223).
    expect(loan?.columns[0]?.id).toBe(loan?.primaryKey?.[0]);
    expect(loan?.columns[1]).toEqual({ id: 'col_loan__account_number', name: 'account_number', nullable: true, physicalType: 'STRING', role: 'foreignKey' });
    expect(loan?.foreignKeys).toEqual([
      { realizes: 'rel_account_loan', columns: ['col_loan__account_number'], references: { table: 'tbl_account', columns: ['col_account__account_number'] } },
    ]);
  });

  it('is deterministic when collections and keys are shuffled', () => {
    const d = doc(customerText);
    const reversed = (o: unknown): unknown =>
      Array.isArray(o) ? o.map(reversed) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, reversed(v)])) : o;
    const shuffled = reversed({ ...d, objects: [...d.objects].reverse(), relationships: [...d.relationships].reverse() }) as ModelDoc;
    const bytes = (m: ModelDoc): string => serialize({ ...d, physical: physicalize(m, view()).physical }, modelKind);
    expect(bytes(shuffled)).toBe(customerText);
  });

  it('re-running is a no-op (changed: false)', () => {
    const registry = view();
    expect(physicalizeText(customerText, { registry })).toEqual({ ok: true, text: customerText, changed: false });
    const empty = customerText.replace(/"physical": \[[\s\S]*\n {2}\],\n {2}"diagrams"/, '"physical": [],\n  "diagrams"');
    const first = physicalizeText(empty, { registry });
    expect(first).toEqual({ ok: true, text: customerText, changed: true });
  });

  it('reports a hand-edited physical column as PHYSICAL_DRIFT naming the column ID', () => {
    expect(codes(customerText, view())).toEqual([]);
    const edited = customerText.replace('"name": "credit_limit"', '"name": "credit_lim"');
    expect(codes(edited, view())).toEqual([{ code: 'PHYSICAL_DRIFT', path: '/physical/1/columns/5/name', objectId: 'col_customer__credit_limit' }]);
    expect(physicalizeText(edited, { registry: view() })).toEqual({ ok: true, text: customerText, changed: true });
  });

  it('treats an engineVersion-only difference as one warning, not drift (D55)', () => {
    const old = customerText.replaceAll(`"engineVersion": "${ENGINE_VERSION}"`, '"engineVersion": "0.0.0-old"');
    const got = validateText('model', old, { gate: 'check', registry: view() });
    expect(got.map((d) => [d.code, d.severity, d.objectId])).toEqual([['PHYSICAL_ENGINE_VERSION', 'warning', 'tbl_address']]);
  });

  it("makes customer drift when product:obj_account's key changes (D44)", () => {
    const product = productText.replace('"length": 16,\n', '').replace('"logicalType": "string",\n          "name": "Account number"', '"logicalType": "bigint",\n          "name": "Account number"');
    expect(product).not.toBe(productText);
    expect(codes(customerText, view({ product }))).toEqual([
      { code: 'PHYSICAL_DRIFT', path: '/physical/3/columns/1/physicalType', objectId: 'col_holds__account_number' },
    ]);
  });

  it('without a registry, neither checks nor drops link-derived tables', () => {
    expect(codes(customerText)).toEqual([{ code: 'REF_CROSS_UNCHECKED', path: '/physical', objectId: null }]);
    const r = physicalizeText(customerText);
    expect(r.ok ? [] : r.errors.map((d) => d.code)).toEqual(['REF_CROSS_UNCHECKED']);
  });

  it('never blocks apply on physical drift (Decision 4)', () => {
    const ops = [{ op: 'addAttribute', objectId: 'obj_address', name: 'Town', logicalType: 'string' }];
    const r = applyText('model', customerText, ops, { registry: view() });
    expect(r.ok).toBe(true);
    if (r.ok) expect(codes(r.text, view()).map((d) => [d.code, d.objectId])).toContainEqual(['PHYSICAL_DRIFT', 'col_address__town']);
  });

  it('stamps ENGINE_VERSION equal to the core package version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(ENGINE_VERSION).toBe(pkg.version);
  });
});

describe('FK references and bridge table names', () => {
  type Ref = { table: string; columns: string[] };
  const refs = (m: ModelDoc, registry: RegistryView | undefined, id: string): Ref[] =>
    (physicalize(m, registry).physical.find((t) => t.id === id)?.foreignKeys ?? []).map((f) => f.references);
  const c = doc(customerText);
  const withRel = (m: ModelDoc, params: Record<string, unknown>): ModelDoc => ({
    ...m,
    relationships: m.relationships.map((r) => ({ ...r, physicalization: { pattern: 'bridge' as const, params } })),
  });
  const linkView = (params: Record<string, unknown>): RegistryView => {
    const v = view();
    const doc = { ...v.doc, links: v.doc.links.map((l) => ({ ...l, physicalization: { owner: 'customer', pattern: 'bridge' as const, params } })) };
    return createRegistryView(doc, new Map(v.modelIds().map((id) => [id, v.model(id) as ModelDoc])));
  };

  it('defaults to the surrogate key, including an scd2 parent, and falls back to the PK without one', () => {
    expect(refs(c, view(), 'tbl_holds')).toEqual([
      { table: 'tbl_customer', columns: ['col_customer__surrogate_key'] }, // scd2 parent: its surrogate
      { table: 'product:tbl_account', columns: ['product:col_account__account_number'] }, // product has no surrogate
    ]);
    expect(refs(withRel(c, {}), view(), 'tbl_customer_address')).toEqual([
      { table: 'tbl_customer', columns: ['col_customer__surrogate_key'] },
      { table: 'tbl_address', columns: ['col_address__surrogate_key'] },
    ]);
  });

  it('honours settings.fkReferences = businessKey', () => {
    const m = { ...withRel(c, {}), settings: { ...c.settings, fkReferences: 'businessKey' as const } };
    expect(refs(m, view(), 'tbl_customer_address')).toEqual([
      { table: 'tbl_customer', columns: ['col_customer__customer_number'] },
      { table: 'tbl_address', columns: ['col_address__address_id'] },
    ]);
    expect(refs(m, view(), 'tbl_holds')[0]).toEqual({ table: 'tbl_customer', columns: ['col_customer__customer_number'] });
  });

  it('lets a relationship or link override the setting', () => {
    expect(refs(c, view(), 'tbl_customer_address')[0]).toEqual({ table: 'tbl_customer', columns: ['col_customer__customer_number'] });
    expect(refs(c, linkView({ fkReferences: 'businessKey' }), 'tbl_holds')[0]).toEqual({ table: 'tbl_customer', columns: ['col_customer__customer_number'] });
  });

  it('rejects an attr pin when that end references the surrogate key', () => {
    const m = withRel(c, { fkColumns: [{ end: 'to', attr: 'att_address_id', name: 'addr_id' }] });
    expect(physicalize(m, view()).diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['PHYS_PARAM_INVALID', '/relationships/0/physicalization/params/fkColumns/0'],
    ]);
  });

  it('lets an attr-less pin rename the surrogate FK column, for a relationship and for the holds link', () => {
    const col = (m: ModelDoc, v: RegistryView, id: string, colId: string): [string | undefined, string[]] => {
      const r = physicalize(m, v);
      return [r.physical.find((t) => t.id === id)?.columns.find((x) => x.id === colId)?.name, r.diagnostics.map((d) => d.code)];
    };
    const pin = { fkColumns: [{ end: 'from', name: 'cust_sk' }] };
    expect(col(withRel(c, pin), view(), 'tbl_customer_address', 'col_customer_address__customer_sk')).toEqual(['cust_sk', []]);
    expect(col(c, linkView(pin), 'tbl_holds', 'col_holds__customer_sk')).toEqual(['cust_sk', []]);
  });

  it('rejects an attr-less pin on a business-key end, duplicate pins, and checks pinned surrogate names', () => {
    const diags = (params: Record<string, unknown>): string[][] => physicalize(withRel(c, params), view()).diagnostics.map((d) => [d.code, d.path]);
    const at = (k: number, tail = ''): string => `/relationships/0/physicalization/params/fkColumns/${k}${tail}`;
    expect(diags({ fkReferences: 'businessKey', fkColumns: [{ end: 'from', name: 'cust_sk' }] })).toEqual([['PHYS_PARAM_INVALID', at(0)]]);
    expect(diags({ fkColumns: [{ end: 'from', name: 'a_sk' }, { end: 'from', name: 'b_sk' }] })).toEqual([['PHYS_PARAM_INVALID', at(1)]]);
    expect(diags({ fkColumns: [{ end: 'from', name: 'Cust-SK' }] })).toEqual([['NAMING_STYLE', at(0, '/name')]]);
  });

  it('pins the bridge table name without changing its ID, for a relationship and for the holds link', () => {
    expect(physicalize(c, view()).physical.find((t) => t.id === 'tbl_customer_address')?.name).toBe('customer_address_xref');
    const t = physicalize(c, linkView({ tableName: 'customer_account_holding' })).physical.find((x) => x.realizes[0] === 'lnk_holds');
    expect([t?.id, t?.name]).toEqual(['tbl_holds', 'customer_account_holding']);
  });

  it('physicalizes M:N with no pattern as the same bridge (D62), and rejects an explicit fk link pattern on M:N', () => {
    const noPattern = { ...c, relationships: c.relationships.map(({ physicalization, ...r }) => ({ ...r, physicalization: { params: physicalization?.params } })) };
    const v = view();
    const linkDoc = (pattern?: 'fk') => ({ ...v.doc, links: v.doc.links.map((l) => ({ ...l, physicalization: { owner: l.physicalization!.owner, ...(pattern && { pattern }), params: l.physicalization!.params } })) });
    const linkView = (pattern?: 'fk') => createRegistryView(linkDoc(pattern), new Map(v.modelIds().map((id) => [id, v.model(id) as ModelDoc])));
    const all = (r: ReturnType<typeof physicalize>): string => r.physical.map((t) => table(r.physical, t.id)).join('');
    const fresh = physicalize(noPattern, linkView());
    expect(fresh.diagnostics).toEqual([]);
    expect(all(fresh)).toBe(all(physicalize(c, v)));
    expect(physicalize(c, linkView('fk')).diagnostics.map((d) => [d.code, d.objectId])).toEqual([['PHYS_PARAM_INVALID', 'lnk_holds']]);
  });

  it('checks a pinned table name against the naming standard and ignores it off a bridge', () => {
    const bad = withRel(c, { tableName: 'Customer-Address' });
    expect(physicalize(bad, view()).diagnostics.map((d) => [d.code, d.path])).toEqual([['NAMING_STYLE', '/relationships/0/physicalization/params/tableName']]);
    const reserved = { ...withRel(c, { tableName: 'xref' }), settings: { ...c.settings, namingStandard: { reservedWords: ['XREF'] } } };
    expect(physicalize(reserved, view()).diagnostics.map((d) => [d.code, d.path])).toEqual([['NAMING_VIOLATION', '/relationships/0/physicalization/params/tableName']]);
    const p = doc(productText);
    const fk = { ...p, relationships: p.relationships.map((r) => ({ ...r, physicalization: { params: { tableName: 'x' } } })) };
    const ignored = physicalize(fk);
    expect(ignored.diagnostics.map((d) => [d.code, d.severity, d.path])).toEqual([['PHYS_PARAM_IGNORED', 'warning', '/relationships/0/physicalization/params/tableName']]);
    expect(ignored.physical).toEqual(physicalize(p).physical);
  });

  it("makes customer drift when product:obj_account's surrogate key changes type", () => {
    const sk = (strategy: string): string => productText.replace('"settings": {', `"settings": {\n    "surrogateKey": {\n      "strategy": "${strategy}"\n    },`);
    const synced = physicalizeText(customerText, { registry: view({ product: sk('identity') }) });
    if (!synced.ok) throw new Error(JSON.stringify(synced.errors));
    expect(codes(synced.text, view({ product: sk('identity') }))).toEqual([]);
    for (const strategy of ['uuid', 'hash']) {
      expect(codes(synced.text, view({ product: sk(strategy) }))).toEqual([
        { code: 'PHYSICAL_DRIFT', path: '/physical/3/columns/1/physicalType', objectId: 'col_holds__account_sk' },
      ]);
    }
  });

  it('a hash surrogate key is a STRING NOT NULL column, and foreign keys and kinds take its type (D81)', () => {
    const typed = (d: ModelDoc, settings: ModelDoc['settings'] = {}) => {
      const r = physicalize({ ...d, settings: { ...d.settings, surrogateKey: { strategy: 'hash' }, ...settings } }, view({ product: productText }));
      return r.physical.flatMap((t) => t.columns.filter((c) => /_sk$/.test(c.name)).map((c) => `${t.name}.${c.name} ${c.physicalType}${c.nullable ? '' : ' NOT NULL'}${c.role === 'surrogateKey' ? ' SK' : ''}`));
    };
    expect(typed(doc(productText))).toEqual(['account.account_sk STRING NOT NULL SK', 'loan.loan_sk STRING NOT NULL SK', 'loan.account_sk STRING']);
    // The type is the one for text, not the one for a UUID.
    expect(typed(doc(productText), { typeMapping: { databricks: { uuid: 'CHAR(36)' } } })[0]).toBe('account.account_sk STRING NOT NULL SK');
    // Kinds share the supertype's hash.
    const split = typed(doc(fx('party.model.json').replace('"pattern": "subtype.rollup"', '"pattern": "subtype.split"')));
    expect(split.length).toBeGreaterThan(1);
    expect(split.every((c) => c.includes(' STRING'))).toBe(true);
    // A table with history gets one too, and no warning.
    const versioned = physicalize({ ...doc(customerText), settings: { surrogateKey: { strategy: 'hash' } } }, view({ product: productText }));
    expect(versioned.physical.find((t) => t.id === 'tbl_customer')).toMatchObject({ columns: expect.arrayContaining([expect.objectContaining({ name: 'customer_sk', physicalType: 'STRING', nullable: false })]) });
    expect(versioned.diagnostics.map((d) => d.code)).not.toContain('SCD2_NO_SURROGATE');
  });
});

describe('naming standard', () => {
  it('applies abbreviations, case, prefix and suffix', () => {
    const abbreviations = [{ word: 'number', abbreviation: 'no' }];
    expect(physicalName('Customer number', { abbreviations })).toBe('customer_no');
    expect(physicalName('Customer number', { case: 'camel', abbreviations })).toBe('customerNo');
    expect(physicalName('Customer number', { case: 'pascal' })).toBe('CustomerNumber');
    expect(physicalName('Customer number', { case: 'upper_snake' })).toBe('CUSTOMER_NUMBER');
    expect(tableName('Loan', { tablePrefix: 't_', tableSuffix: '_v1' })).toBe('t_loan_v1');
  });

  it('reports too-long and duplicate names on the driving logical element', () => {
    const d = doc(productText);
    const long = { ...d, settings: { ...d.settings, namingStandard: { maxLength: 8 } } };
    const got = physicalize(long).diagnostics.map(({ code, path, objectId }) => ({ code, path, objectId }));
    expect(got).toContainEqual({ code: 'NAMING_VIOLATION', path: '/objects/0/attributes/0/name', objectId: 'obj_account' });
    const twice = { ...d, objects: d.objects.map((o) => (o.id === 'obj_loan' ? { ...o, name: 'Account' } : o)) };
    expect(physicalize(twice).diagnostics.map((x) => [x.code, x.path, x.objectId])).toEqual([['NAMING_VIOLATION', '/objects/1', 'obj_loan']]);
  });
});

describe('object table name pin (D71)', () => {
  const d = doc(productText);
  const pin = (m: ModelDoc, id: string, tableName: string): ModelDoc => ({
    ...m,
    objects: m.objects.map((o) => (o.id === id ? { ...o, physicalization: { pattern: o.physicalization?.pattern ?? '1:1', ...o.physicalization, params: { ...o.physicalization?.params, tableName } } } : o)),
  });

  it('names the table without changing its ID; a pin that collides is a NAMING_VIOLATION error', () => {
    const r = physicalize(pin(d, 'obj_loan', 'legacy_loans'));
    expect(r.diagnostics).toEqual([]);
    expect(r.physical.find((t) => t.id === 'tbl_loan')?.name).toBe('legacy_loans');
    const clash = physicalize(pin(d, 'obj_loan', 'ACCOUNT')).diagnostics;
    expect(clash.map((x) => [x.code, x.severity, x.objectId])).toContainEqual(['NAMING_VIOLATION', 'error', 'obj_loan']);
    expect(physicalize(pin(d, 'obj_loan', 'Legacy-Loans')).diagnostics.map((x) => [x.code, x.path])).toEqual([['NAMING_STYLE', '/objects/1/physicalization/params/tableName']]);
  });

  it('pins a split kind table; on a rolled-up kind it is ignored', () => {
    const party = fx('party.model.json');
    const split = doc(party.replace('"pattern": "subtype.rollup"', '"pattern": "subtype.split"'));
    expect(physicalize(pin(split, 'obj_person', 'individual')).physical.find((t) => t.id === 'tbl_person')?.name).toBe('individual');
    const rolled = physicalize(pin(doc(party), 'obj_person', 'individual'));
    expect(rolled.diagnostics.map((x) => [x.code, x.objectId])).toEqual([['PHYS_PARAM_IGNORED', 'obj_person']]);
    expect(rolled.physical).toEqual(physicalize(doc(party)).physical);
  });
});

describe('subtype patterns', () => {
  const rollupText = fx('party.model.json');
  const splitText = rollupText.replace('"pattern": "subtype.rollup"', '"pattern": "subtype.split"');
  const run = (text: string): string => {
    const r = physicalizeText(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
    return r.text;
  };

  it.each([
    ['subtype.rollup', rollupText],
    ['subtype.split', splitText],
  ])('%s matches its golden, validates clean and re-physicalizing is a no-op', (name, text) => {
    const out = run(text);
    expectGolden(import.meta.url, `physical.${name}.party.json`, out);
    expect(codes(out)).toEqual([]);
    expect(physicalizeText(out)).toEqual({ ok: true, text: out, changed: false });
  });

  it('rollup: one table, nullable subtype columns, discriminator, subtype relationships retarget with nullable FKs', () => {
    const tables = doc(run(rollupText)).physical;
    const party = tables.find((t) => t.id === 'tbl_party');
    expect(tables.map((t) => t.id)).toEqual(['tbl_branch', 'tbl_loan_application', 'tbl_party']);
    expect(party?.realizes).toEqual(['obj_party', 'obj_organization', 'obj_person']);
    expect(party?.columns.find((c) => c.role === 'discriminator')).toEqual({ id: 'col_party__discriminator', name: 'party_type', nullable: false, physicalType: 'STRING', role: 'discriminator' });
    expect(party?.columns.find((c) => c.realizes === 'att_birth_date')?.nullable).toBe(true);
    expect(party?.foreignKeys?.map((f) => [f.realizes, f.references.table])).toEqual([['rel_branch_person', 'tbl_branch']]);
    expect(party?.columns.find((c) => c.role === 'foreignKey')?.nullable).toBe(true); // toOptional false, but other subtypes' rows have none
    expect(tables.find((t) => t.id === 'tbl_loan_application')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_party', columns: ['col_party__party_number'] });
  });

  it('rollup: pins the discriminator name; the pin is ignored off rollup', () => {
    const pinned = rollupText.replace('"pattern": "subtype.rollup"', '"params": { "discriminatorColumn": "kind" },\n        "pattern": "subtype.rollup"');
    expect(doc(run(pinned)).physical.find((t) => t.id === 'tbl_party')?.columns.find((c) => c.role === 'discriminator')?.name).toBe('kind');
    const bad = pinned.replace('"pattern": "subtype.rollup"', '"pattern": "subtype.split"');
    expect(physicalize(doc(bad)).diagnostics.map((d) => [d.code, d.path])).toEqual([['PHYS_PARAM_IGNORED', '/objects/3/physicalization/params/discriminatorColumn']]);
    expect(physicalize(doc(bad)).physical).toEqual(physicalize(doc(splitText)).physical);
  });

  it('split: subtype tables share the supertype key as PK and FK; relationships stay on the subtype table', () => {
    const tables = doc(run(splitText)).physical;
    const person = tables.find((t) => t.id === 'tbl_person');
    expect(person?.primaryKey).toEqual(['col_person__party_number']);
    expect(person?.columns[0]).toEqual({ id: 'col_person__party_number', name: 'party_number', nullable: false, physicalType: 'STRING', realizes: 'att_party_number', role: 'foreignKey' });
    expect(person?.foreignKeys?.map((f) => [f.realizes, f.references.table])).toEqual([['obj_person', 'tbl_party'], ['rel_branch_person', 'tbl_branch']]);
    expect(tables.find((t) => t.id === 'tbl_loan_application')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_person', columns: ['col_person__party_number'] });
  });

  it('split with a surrogate key: subtypes carry the supertype surrogate as PK/FK and are referenced by it', () => {
    const sk = splitText.replace('"settings": {', '"settings": {\n    "surrogateKey": {\n      "strategy": "identity"\n    },');
    const tables = doc(run(sk)).physical;
    const person = tables.find((t) => t.id === 'tbl_person');
    expect(person?.primaryKey).toEqual(['col_person__party_sk']);
    expect(person?.columns.filter((c) => c.role === 'surrogateKey')).toEqual([]);
    expect(tables.find((t) => t.id === 'tbl_loan_application')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_person', columns: ['col_person__party_sk'] });
  });

  it.each(['subtype.rollup', 'subtype.split'] as const)('%s without kinds warns once and stores the object as 1:1, keeping history and params (D77)', (pattern) => {
    const d = doc(rollupText);
    const party = (physicalization: ModelDoc['objects'][number]['physicalization']): ModelDoc => ({
      ...d,
      objects: d.objects.filter((o) => o.supertype === undefined).map((o) => (o.id === 'obj_party' ? { ...o, physicalization } : o)),
    });
    const kept = { history: 'scd2' as const, params: { tableName: 'party_master', scd2: { validFrom: 'start_ts' } } };
    const cases = [
      [{ pattern }, { pattern: '1:1' }],
      [{ pattern, params: { discriminatorColumn: 'kind' } }, { pattern: '1:1' }],
      [{ ...kept, pattern, params: { ...kept.params, discriminatorColumn: 'kind' } }, { ...kept, pattern: '1:1' }],
    ] as const;
    for (const [set, plain] of cases) {
      const r = physicalize(party(set));
      expect(r.diagnostics.map((x) => [x.code, x.severity, x.path])).toEqual([['PHYS_PARAM_IGNORED', 'warning', '/objects/2/physicalization/pattern']]);
      expect(r.diagnostics[0]?.fixes?.[0]?.ops).toEqual([{ op: 'setPhysicalization', target: 'obj_party', physicalization: plain }]);
      expect(r.physical).toEqual(physicalize(party(plain)).physical);
      expect(r.physical.find((t) => t.id === 'tbl_party')?.generatedBy.pattern).toBe('history' in plain ? 'scd2' : '1:1');
    }
    // A kind that is only conceptual is not stored, so it does not count.
    const unticked: ModelDoc = { ...d, relationships: [], objects: d.objects.map((o) => (o.supertype ? { ...o, layers: ['conceptual'] } : o)) };
    expect(physicalize(unticked).diagnostics.map((x) => x.code)).toEqual(['PHYS_PARAM_IGNORED']);
  });

  it('deleting the last kind leaves a model that physicalizes, with a warning and no drift (D77)', () => {
    const d = doc(rollupText);
    const model: ModelDoc = { ...d, objects: d.objects.filter((o) => o.id === 'obj_party' || o.id === 'obj_person'), relationships: [], physical: [], diagrams: [] };
    const r = applyModelText(JSON.stringify(model), [{ op: 'removeObject', id: 'obj_person' }]);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(validateText('model', r.text, { gate: 'check' }).map((x) => [x.code, x.severity])).toEqual([['PHYS_PARAM_IGNORED', 'warning']]);
    expect(doc(r.text).physical.map((t) => [t.id, t.generatedBy.pattern])).toEqual([['tbl_party', '1:1']]);
  });

  it('reports a subtype with its own non-1:1 pattern', () => {
    const d = doc(rollupText);
    const own = { ...d, objects: d.objects.map((o) => (o.id === 'obj_person' ? { ...o, physicalization: { pattern: 'subtype.split' as const } } : o)) };
    expect(physicalize(own).diagnostics.map((x) => [x.code, x.path])).toEqual([['PHYS_PARAM_INVALID', '/objects/4/physicalization/pattern']]);
  });

  // D68 (#155): history combines with subtype.rollup and subtype.split.
  const partyHistory = (text: string): string => text.replace('"formatVersion": "1.2"', '"formatVersion": "1.9"').replace(/("pattern": "subtype\.(rollup|split)")/, '"history": "scd2",\n        $1');
  const personHistory = (text: string): string => text.replace('"name": "Person",', '"name": "Person",\n      "physicalization": { "history": "scd2", "pattern": "1:1" },');
  const businessKey = (text: string): string => text.replace('"settings": {', '"settings": {\n    "fkReferences": "businessKey",');
  const splitBoth = personHistory(partyHistory(splitText));

  it.each([
    ['subtype.rollup.history', partyHistory(rollupText), []],
    ['subtype.split.history-supertype', partyHistory(splitText), []],
    ['subtype.split.history', splitBoth, []],
    ['subtype.split.history-business-key', businessKey(splitBoth), ['SCD2_FK_BUSINESS_KEY']],
  ])('%s matches its golden, validates and re-physicalizing is a no-op', (name, text, found) => {
    const out = run(text);
    expectGolden(import.meta.url, `physical.${name}.party.json`, out);
    expect(codes(out).map((d) => d.code)).toEqual(found);
    expect(physicalizeText(out)).toEqual({ ok: true, text: out, changed: false });
  });

  it('rollup + history: one versioned table, discriminator and subtype columns before the history columns', () => {
    const party = doc(run(partyHistory(rollupText))).physical.find((t) => t.id === 'tbl_party');
    expect(party?.primaryKey).toEqual(['col_party__surrogate_key']);
    expect(party?.columns.map((c) => c.role ?? c.realizes)).toEqual([
      'surrogateKey', 'att_party_number', 'foreignKey', 'att_party_name', 'discriminator', 'att_registration_number', 'att_birth_date', 'validFrom', 'validTo', 'isCurrent', 'audit',
    ]);
  });

  it('split + history on the supertype only: subtypes link by its business key, which is also their primary key', () => {
    const tables = doc(run(partyHistory(splitText))).physical;
    expect(tables.find((t) => t.id === 'tbl_party')?.primaryKey).toEqual(['col_party__surrogate_key']);
    const person = tables.find((t) => t.id === 'tbl_person');
    expect(person?.primaryKey).toEqual(['col_person__party_number']);
    expect(person?.foreignKeys?.[0]).toEqual({ realizes: 'obj_person', columns: ['col_person__party_number'], references: { table: 'tbl_party', columns: ['col_party__party_number'] } });
    expect(tables.find((t) => t.id === 'tbl_loan_application')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_person', columns: ['col_person__party_number'] });
  });

  it('split + history on a subtype: its own surrogate key per version, FKs into it reference that key', () => {
    const tables = doc(run(splitBoth)).physical;
    const person = tables.find((t) => t.id === 'tbl_person');
    expect(person?.primaryKey).toEqual(['col_person__surrogate_key']);
    expect(person?.columns.map((c) => c.role ?? c.realizes)).toEqual(['surrogateKey', 'foreignKey', 'foreignKey', 'att_birth_date', 'validFrom', 'validTo', 'isCurrent', 'audit']);
    expect(tables.find((t) => t.id === 'tbl_organization')?.columns.some((c) => c.role === 'validFrom')).toBe(false);
    expect(tables.find((t) => t.id === 'tbl_loan_application')?.foreignKeys?.[0]?.references).toEqual({ table: 'tbl_person', columns: ['col_person__surrogate_key'] });
  });

  it('split + history: a subtype without a surrogate key is keyed by the link plus valid-from; a supertype without a business key is refused', () => {
    const noSk = businessKey(splitBoth).replace('"settings": {', '"settings": {\n    "surrogateKey": { "strategy": "none" },');
    const r = physicalize(doc(noSk));
    expect(r.physical.find((t) => t.id === 'tbl_person')?.primaryKey).toEqual(['col_person__party_number', 'col_person__valid_from']);
    expect(r.diagnostics.map((d) => [d.code, d.objectId])).toEqual([['SCD2_NO_SURROGATE', 'obj_party'], ['SCD2_NO_SURROGATE', 'obj_person'], ['SCD2_FK_BUSINESS_KEY', 'rel_person_application']]);
    const keyed = doc(partyHistory(splitText));
    const party = keyed.objects.findIndex((o) => o.id === 'obj_party');
    const keyless = { ...keyed, objects: keyed.objects.map((o, k) => (k === party ? { ...o, attributes: o.attributes.filter((a) => a.keyRole !== 'primary') } : o)) };
    expect(physicalize(keyless).diagnostics.map((d) => [d.code, d.path])).toContainEqual(['PHYS_PARAM_INVALID', `/objects/${party}`]);
  });

  it('history on a rolled-up subtype is ignored: the supertype decides', () => {
    const d = doc(personHistory(rollupText));
    const fix = [{ op: 'setPhysicalization', target: 'obj_person', physicalization: { pattern: '1:1' } }];
    expect(physicalize(d).diagnostics.map((x) => [x.code, x.path, x.fixes?.[0]?.ops])).toEqual([['PHYS_PARAM_IGNORED', '/objects/4/physicalization/history', fix]]);
    expect(physicalize(d).physical).toEqual(physicalize(doc(rollupText)).physical);
  });

  it('history on a 1:1 object keeps generatedBy scd2, so pre-D68 physical layers are unchanged', () => {
    const t = physicalize(doc(customerText)).physical.find((x) => x.id === 'tbl_customer');
    expect(t?.generatedBy.pattern).toBe('scd2');
    expect(t?.columns.map((c) => c.role).filter((r) => r === 'validFrom' || r === 'validTo' || r === 'isCurrent')).toEqual(['validFrom', 'validTo', 'isCurrent']);
  });

  it('with an explicit 1:1 on the supertype, every object keeps its own table', () => {
    const plain = rollupText.replace('"pattern": "subtype.rollup"', '"pattern": "1:1"');
    // (obj_person then has no key of its own, so rel_person_application cannot be realized: as before subtypes.)
    expect(physicalize(doc(plain)).physical.map((t) => t.id)).toEqual(['tbl_branch', 'tbl_loan_application', 'tbl_organization', 'tbl_party', 'tbl_person']);
  });
});

// D70 (#180): kinds of kinds. Party -> Organization -> Charity/Company/Trust, and Party -> Person; the root decides.
describe('multi-level subtype trees (D70)', () => {
  const rollupText = fx('party-tree.model.json');
  const splitText = rollupText.replace('"pattern": "subtype.rollup"', '"pattern": "subtype.split"');
  const run = (text: string): string => {
    const r = physicalizeText(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
    return r.text;
  };
  const withPhys = (text: string, name: string, phys: string): string => text.replace(`"name": "${name}",`, `"name": "${name}",\n      "physicalization": ${phys},`);
  const history = (text: string, ...names: string[]): string =>
    names.reduce((t, n) => (n === 'Party' ? t.replace(/("pattern": "subtype\.(rollup|split)")/, '"history": "scd2",\n        $1') : withPhys(t, n, '{ "history": "scd2", "pattern": "1:1" }')), text);
  const kinds = ['Organization', 'Charity', 'Company', 'Trust', 'Person'];
  const tables = (text: string): PhysicalObject[] => doc(run(text)).physical;
  const find = (ts: readonly PhysicalObject[], id: string): PhysicalObject => ts.find((t) => t.id === id)!;

  it.each([
    ['subtype.rollup.tree', rollupText, []],
    ['subtype.split.tree', splitText, []],
    ['subtype.split.tree.history-middle', history(splitText, 'Organization'), []],
    ['subtype.split.tree.history', history(splitText, 'Party', ...kinds), []],
  ])('%s matches its golden, validates and re-physicalizing is a no-op', (name, text, found) => {
    const out = run(text);
    expectGolden(import.meta.url, `physical.${name}.party.json`, out);
    expect(codes(out).map((d) => d.code)).toEqual(found);
    expect(physicalizeText(out)).toEqual({ ok: true, text: out, changed: false });
  });

  it('rollup: one table for every level, columns in tree order (pre-order, siblings by ID), a row may stop at a middle level', () => {
    const ts = tables(rollupText);
    expect(ts.map((t) => t.id)).toEqual(['tbl_branch', 'tbl_loan_application', 'tbl_party', 'tbl_share_listing']);
    const party = find(ts, 'tbl_party');
    expect(party.realizes).toEqual(['obj_party', 'obj_organization', 'obj_charity', 'obj_company', 'obj_trust', 'obj_person']);
    expect(party.columns.map((c) => c.role ?? c.realizes)).toEqual([
      'att_party_number', 'foreignKey', 'foreignKey', 'att_party_name', 'discriminator',
      'att_registration_number', 'att_incorporation_country', 'att_charity_number', 'att_stock_ticker', 'att_trustee_count', 'att_birth_date', 'audit',
    ]);
    expect(party.columns.filter((c) => c.realizes !== undefined && c.realizes !== 'att_party_number' && c.realizes !== 'att_party_name').every((c) => c.nullable)).toBe(true);
    // Relationships into a middle kind and a leaf kind land on (or reference) the one table.
    expect(party.foreignKeys?.map((f) => [f.realizes, f.references.table])).toEqual([['rel_branch_organization', 'tbl_branch'], ['rel_branch_person', 'tbl_branch']]);
    expect(party.columns.filter((c) => c.role === 'foreignKey').every((c) => c.nullable)).toBe(true);
    expect(find(ts, 'tbl_loan_application').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_party', columns: ['col_party__party_number'] });
    expect(find(ts, 'tbl_share_listing').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_party', columns: ['col_party__party_number'] });
  });

  it('split: one table per level, each linked to its direct parent by the root key', () => {
    const ts = tables(splitText);
    expect(ts.map((t) => t.id)).toEqual(['tbl_branch', 'tbl_charity', 'tbl_company', 'tbl_loan_application', 'tbl_organization', 'tbl_party', 'tbl_person', 'tbl_share_listing', 'tbl_trust']);
    const link = (id: string): unknown => find(ts, id).foreignKeys?.find((f) => f.realizes.startsWith('obj_'));
    expect(link('tbl_organization')).toEqual({ realizes: 'obj_organization', columns: ['col_organization__party_number'], references: { table: 'tbl_party', columns: ['col_party__party_number'] } });
    for (const k of ['company', 'charity', 'trust']) {
      expect(link(`tbl_${k}`)).toEqual({ realizes: `obj_${k}`, columns: [`col_${k}__party_number`], references: { table: 'tbl_organization', columns: ['col_organization__party_number'] } });
      expect(find(ts, `tbl_${k}`).primaryKey).toEqual([`col_${k}__party_number`]);
      expect(find(ts, `tbl_${k}`).columns[0]?.realizes).toBe('att_party_number');
    }
    expect(link('tbl_person')).toEqual({ realizes: 'obj_person', columns: ['col_person__party_number'], references: { table: 'tbl_party', columns: ['col_party__party_number'] } });
    // A relationship into the middle kind references (or lands on) its own table.
    expect(find(ts, 'tbl_loan_application').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_organization', columns: ['col_organization__party_number'] });
    expect(find(ts, 'tbl_organization').foreignKeys?.[1]).toMatchObject({ realizes: 'rel_branch_organization', references: { table: 'tbl_branch' } });
    expect(find(ts, 'tbl_share_listing').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_company', columns: ['col_company__party_number'] });
    // query follows the FK chain to the key attribute: company -> organization -> party.
    expect(fkMappings(doc(splitText)).get('rel_company_listing')?.ends[0]?.pairs[0]?.key).toEqual({ kind: 'businessKey', attr: 'att_party_number' });
  });

  it('split + history on the middle kind only: its own surrogate key, and its kinds link to it by the entity key', () => {
    const ts = tables(history(splitText, 'Organization'));
    const org = find(ts, 'tbl_organization');
    expect(org.primaryKey).toEqual(['col_organization__surrogate_key']);
    expect(org.columns.map((c) => c.role ?? c.realizes)).toEqual(['surrogateKey', 'foreignKey', 'foreignKey', 'att_registration_number', 'att_incorporation_country', 'validFrom', 'validTo', 'isCurrent', 'audit']);
    // Not organization's primary key (one per version), so ddl-databricks omits this SQL FK (#101); physical keeps it.
    expect(find(ts, 'tbl_company').foreignKeys?.[0]).toEqual({ realizes: 'obj_company', columns: ['col_company__party_number'], references: { table: 'tbl_organization', columns: ['col_organization__party_number'] } });
    expect(find(ts, 'tbl_company').primaryKey).toEqual(['col_company__party_number']);
    expect(find(ts, 'tbl_loan_application').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_organization', columns: ['col_organization__surrogate_key'] });
  });

  it('split + history on every level: FKs into a versioned kind reference its own surrogate key', () => {
    const ts = tables(history(splitText, 'Party', ...kinds));
    expect(find(ts, 'tbl_company').primaryKey).toEqual(['col_company__surrogate_key']);
    expect(find(ts, 'tbl_company').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_organization', columns: ['col_organization__party_number'] });
    expect(find(ts, 'tbl_organization').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_party', columns: ['col_party__party_number'] });
    expect(find(ts, 'tbl_share_listing').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_company', columns: ['col_company__surrogate_key'] });
  });

  it('split: a root with a surrogate key and no history, under a versioned middle kind, links every level by that key', () => {
    const sk = history(splitText, 'Organization').replace('"settings": {', '"settings": {\n    "surrogateKey": {\n      "strategy": "identity"\n    },');
    const keyless = doc(sk);
    // (Branch is then referenced by its surrogate key too, so the fixture's business-key pin is dropped.)
    const noKey = {
      ...keyless,
      objects: keyless.objects.map((o) => (o.id === 'obj_party' ? { ...o, attributes: o.attributes.filter((a) => a.keyRole !== 'primary') } : o)),
      relationships: keyless.relationships.map((r) => ({ ...r, physicalization: undefined })),
    };
    const r = physicalize(noKey);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const company = find(r.physical, 'tbl_company');
    expect(company.foreignKeys?.[0]).toEqual({ realizes: 'obj_company', columns: ['col_company__party_sk'], references: { table: 'tbl_organization', columns: ['col_organization__party_sk'] } });
    expect(find(r.physical, 'tbl_organization').foreignKeys?.[0]?.references).toEqual({ table: 'tbl_party', columns: ['col_party__surrogate_key'] });
  });

  it("a middle kind's own subtype pattern is refused, naming the root, with a reset-to-1:1 fix", () => {
    const fix = [{ op: 'setPhysicalization', target: 'obj_organization', physicalization: { pattern: '1:1' } }];
    const org = doc(rollupText).objects.findIndex((o) => o.id === 'obj_organization');
    for (const [root, own] of [['subtype.rollup', 'subtype.split'], ['subtype.split', 'subtype.rollup'], ['1:1', 'subtype.rollup']]) {
      const text = withPhys(rollupText.replace('"pattern": "subtype.rollup"', `"pattern": "${root}"`), 'Organization', `{ "pattern": "${own}" }`);
      const found = physicalize(doc(text)).diagnostics.filter((d) => d.objectId === 'obj_organization');
      expect(found.map((d) => [d.code, d.path, d.fixes?.[0]?.ops])).toEqual([['PHYS_PARAM_INVALID', `/objects/${org}/physicalization/pattern`, fix]]);
      expect(found[0]?.message).toContain('obj_party');
    }
  });

  it('rollup: history on a middle kind is ignored, the root decides', () => {
    const r = physicalize(doc(history(rollupText, 'Organization')));
    expect(r.diagnostics.map((d) => [d.code, d.objectId])).toEqual([['PHYS_PARAM_IGNORED', 'obj_organization']]);
    expect(r.physical).toEqual(physicalize(doc(rollupText)).physical);
  });

  it('with an explicit 1:1 on the root, every level keeps its own table', () => {
    const plain = rollupText.replace('"pattern": "subtype.rollup"', '"pattern": "1:1"');
    expect(physicalize(doc(plain)).physical.map((t) => t.id)).toContain('tbl_company');
    expect(physicalize(doc(plain)).physical.find((t) => t.id === 'tbl_company')?.foreignKeys).toBeUndefined();
  });
});

// D78 (#268): a parent with kinds and no pattern stores a table per kind; an object left without columns is an error.
describe('the default storage of kinds, and tables without columns (D78)', () => {
  const unset = (text: string): string => text.replace(/,\s*"physicalization": \{\s*"pattern": "subtype\.rollup"\s*\}/, '');
  const ops = (text: string, batch: unknown[]) => {
    const r = applyModelText(text, batch);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r;
  };
  const found = (text: string) => physicalize(doc(text)).diagnostics.map((d) => [d.code, d.path, d.objectId]);
  const empty = doc(customerText);
  const base = serialize({ ...empty, settings: {}, imports: [], vvls: [], relationships: [], physical: [], diagrams: [], objects: [{ id: 'obj_loan', name: 'Loan', layers: ['logical'], attributes: [{ id: 'att_loan_id', name: 'Loan id', logicalType: 'uuid', keyRole: 'primary' }] }] }, modelKind);
  const kind = (name: string, supertype: string, attributes: unknown[] = []): unknown => ({ op: 'addObject', name, layers: ['logical'], fields: { supertype }, attributes });

  it.each([['one level', 'party.model.json'], ['several levels', 'party-tree.model.json']])('%s: no pattern on the root generates exactly what subtype.split does', (_, file) => {
    const text = fx(file);
    expect(unset(text)).not.toBe(text);
    const split = physicalize(doc(text.replace('subtype.rollup', 'subtype.split')));
    expect(physicalize(doc(unset(text)))).toEqual(split);
    expect(split.diagnostics).toEqual([]);
  });

  it('an attribute-less kind gets the key of its parent as soon as its supertype is set', () => {
    const r = ops(base, [kind('Term loan', 'obj_loan'), kind('Bridging loan', 'obj_term_loan')]);
    expect([r.physicalized, r.warnings]).toEqual([true, []]);
    const ts = doc(r.text).physical;
    expect(ts.map((t) => [t.id, t.columns.map((c) => c.name), t.primaryKey, t.foreignKeys?.[0]?.references.table])).toEqual([
      ['tbl_bridging_loan', ['loan_id'], ['col_bridging_loan__loan_id'], 'tbl_term_loan'],
      ['tbl_loan', ['loan_id'], ['col_loan__loan_id'], undefined],
      ['tbl_term_loan', ['loan_id'], ['col_term_loan__loan_id'], 'tbl_loan'],
    ]);
    expect(codes(r.text)).toEqual([]);
  });

  it('an explicit 1:1 wins: each kind keeps its own table, and one without attributes is told how to get columns', () => {
    const r = ops(base, [{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1' } }, kind('Term loan', 'obj_loan')]);
    expect(r.physicalized).toBe(false);
    expect(physicalize(doc(r.text)).diagnostics).toMatchObject([{ code: 'TABLE_NO_COLUMNS', objectId: 'obj_term_loan', hint: expect.stringContaining('subtype.split') as string }]);
    const own = ops(r.text, [{ op: 'addAttribute', objectId: 'obj_term_loan', name: 'Term', logicalType: 'integer' }]);
    expect(own.physicalized).toBe(true);
    expect(doc(own.text).physical.map((t) => [t.id, t.generatedBy.pattern, t.foreignKeys])).toEqual([['tbl_loan', '1:1', undefined], ['tbl_term_loan', '1:1', undefined]]);
  });

  it('a parent without a key is asked for one, once, however many empty kinds it has', () => {
    const r = ops(base, [{ op: 'removeAttribute', id: 'att_loan_id' }, kind('Term loan', 'obj_loan'), kind('Bridging loan', 'obj_term_loan')]);
    expect(found(r.text).map(([c, , id]) => [c, id])).toEqual([['PHYS_PARAM_INVALID', 'obj_loan']]);
    expect(physicalize(doc(r.text)).diagnostics[0]!.message).toContain('the default for an object with kinds');
  });

  it('an object without attributes is saved with a warning; validate, physicalize and --check refuse it until it has a column', () => {
    const r = ops(base, [{ op: 'addObject', name: 'Term loan', layers: ['logical'] }]);
    expect([r.physicalized, r.warnings.map((d) => d.code)]).toEqual([false, ['TABLE_NO_COLUMNS']]);
    expect(codes(r.text).map((d) => d.code)).toContain('TABLE_NO_COLUMNS');
    const p = physicalizeText(r.text);
    expect(!p.ok && p.errors.map((d) => d.code)).toEqual(['TABLE_NO_COLUMNS']);
    expect(ops(r.text, [{ op: 'updateObject', id: 'obj_term_loan', set: { supertype: 'obj_loan' } }]).physicalized).toBe(true);
    expect(ops(r.text, [{ op: 'setLayers', id: 'obj_term_loan', layers: ['conceptual'] }]).physicalized).toBe(true);
  });

  it('columns from elsewhere are enough: a foreign key, a surrogate key, audit columns, or the shared table of a rollup', () => {
    const blank = { op: 'addObject', name: 'Term loan', layers: ['logical'] };
    const phys = (target: string, physicalization: unknown) => ({ op: 'setPhysicalization', target, physicalization });
    for (const batch of [
      [blank, { op: 'addRelationship', name: 'has', from: 'obj_loan', to: 'obj_term_loan', cardinality: '1:N' }],
      [blank, phys('obj_term_loan', { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } })],
      [blank, phys('obj_term_loan', { pattern: '1:1', params: { auditColumns: [{ name: 'loaded_at', logicalType: 'timestamp_tz' }] } })],
      [kind('Term loan', 'obj_loan'), phys('obj_loan', { pattern: 'subtype.rollup' })],
    ]) expect(ops(base, batch).warnings).toEqual([]);
  });

  it('a model saved before the default is reported as out of date, and physicalizing it clears that', () => {
    const old = ops(base, [{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1' } }, kind('Term loan', 'obj_loan', [{ name: 'Term', logicalType: 'integer' }])]);
    const text = serialize({ ...doc(old.text), objects: doc(old.text).objects.map((o) => ({ ...o, physicalization: undefined })) }, modelKind);
    const stale = validateText('model', text, { gate: 'validate' });
    expect(new Set(stale.map((d) => d.code))).toEqual(new Set(['PHYSICAL_DRIFT']));
    expect(stale.every((d) => d.hint?.startsWith('Run stc physicalize') && d.fixes?.length === 1)).toBe(true);
    const p = physicalizeText(text);
    expect(p.ok && codes(p.text)).toEqual([]);
  });
});

describe('per-object and per-relationship overrides of settings (#85)', () => {
  const text = fx('overrides.model.json');
  const byId = (m: ModelDoc): Map<string, string> => new Map(physicalize(m).physical.map((t) => [t.id, JSON.stringify(t)]));
  const diags = (m: ModelDoc): string[][] => physicalize(m).diagnostics.map((d) => [d.code, d.path]);

  it('matches its golden, validates clean and re-physicalizing is a no-op', () => {
    const r = physicalizeText(text);
    if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
    expectGolden(import.meta.url, 'physical.overrides.json', r.text);
    expect(codes(r.text)).toEqual([]);
    expect(physicalizeText(r.text)).toEqual({ ok: true, text: r.text, changed: false });
  });

  it.each([
    ['objects', 1, 'auditColumns', ['tbl_country']],
    // Without its surrogate, country is referenced by its key; with one, the customer FK follows it.
    ['objects', 1, 'surrogateKey', ['tbl_country', 'tbl_customer']],
    ['objects', 2, 'auditColumns', ['tbl_customer']],
    ['objects', 2, 'scd2', ['tbl_customer']],
    ['objects', 2, 'surrogateKey', ['tbl_customer']],
    ['relationships', 1, 'auditColumns', ['tbl_customer_address']],
    ['relationships', 1, 'fkReferences', ['tbl_customer_address']],
  ] as const)('%s/%i params.%s changes only %j', (section, i, key, changed) => {
    const m = doc(text);
    const without = structuredClone(m);
    delete (without[section][i]?.physicalization?.params as Record<string, unknown>)[key];
    const a = byId(m);
    const b = byId(without);
    expect([...a.keys()]).toEqual([...b.keys()]);
    expect([...a].filter(([id, t]) => b.get(id) !== t).map(([id]) => id)).toEqual(changed);
  });

  it('merges a partial scd2 override with settings.scd2 field by field', () => {
    const m = doc(text);
    const params = m.objects[2]?.physicalization?.params;
    if (!params) throw new Error('fixture: customer has no params');
    params.scd2 = { validFrom: 'start_ts' };
    const merged = { ...m, settings: { ...m.settings, scd2: { validTo: 'end_ts' } } };
    const cols = physicalize(merged).physical.find((t) => t.id === 'tbl_customer')?.columns ?? [];
    expect(['validFrom', 'validTo', 'isCurrent'].map((r) => cols.find((c) => c.role === r)?.name)).toEqual(['start_ts', 'end_ts', 'is_current']);
    expect(physicalize(merged).diagnostics).toEqual([]);
  });

  it('lets a registry link override audit columns on its bridge', () => {
    const v = view();
    const reg = { ...v.doc, links: v.doc.links.map((l) => ({ ...l, physicalization: { owner: 'customer', pattern: 'bridge' as const, params: { auditColumns: [] } } })) };
    const lv = createRegistryView(reg, new Map(v.modelIds().map((id) => [id, v.model(id) as ModelDoc])));
    expect(physicalize(doc(customerText), lv).physical.find((t) => t.id === 'tbl_holds')?.columns.some((c) => c.role === 'audit')).toBe(false);
  });

  it('reports overrides where they do not apply as ignored, and checks them at their own path', () => {
    const m = doc(text);
    const obj = (o: number, p: Record<string, unknown>): ModelDoc => ({
      ...m,
      objects: m.objects.map((x, k) => (k === o && x.physicalization ? { ...x, physicalization: { ...x.physicalization, params: { ...x.physicalization.params, ...p } } } : x)),
    });
    expect(diags(obj(1, { scd2: { validFrom: 'vf' } }))).toEqual([['PHYS_PARAM_IGNORED', '/objects/1/physicalization/params/scd2']]);
    expect(diags(obj(2, { surrogateKey: { strategy: 'none' } }))).toEqual([['SCD2_NO_SURROGATE', '/objects/2/physicalization/params/surrogateKey/strategy']]);
    expect(diags(obj(2, { surrogateKey: { strategy: 'uuid', name: 'Customer-Key' } }))).toEqual([['NAMING_STYLE', '/objects/2/physicalization/params/surrogateKey/name']]);
    expect(diags(obj(1, { auditColumns: [{ name: 'Load-TS', logicalType: 'timestamp' }] }))).toEqual([['NAMING_STYLE', '/objects/1/physicalization/params/auditColumns/0/name']]);
    const fkRel = { ...m, relationships: m.relationships.map((r, k) => (k === 0 ? { ...r, physicalization: { params: { auditColumns: [] } } } : r)) };
    expect(diags(fkRel)).toEqual([['PHYS_PARAM_IGNORED', '/relationships/0/physicalization/params/auditColumns']]);
  });

  it('reports overrides on a rolled-up or split subtype that its table cannot honour', () => {
    const party = doc(fx('party.model.json'));
    const person = party.objects.findIndex((o) => o.id === 'obj_person');
    const sub = (pattern: 'subtype.rollup' | 'subtype.split', params: Record<string, unknown>): ModelDoc => ({
      ...party,
      objects: party.objects.map((o, k) =>
        k === person ? { ...o, physicalization: { pattern: '1:1' as const, params } } : o.physicalization?.pattern === 'subtype.rollup' ? { ...o, physicalization: { ...o.physicalization, pattern } } : o,
      ),
    });
    expect(diags(sub('subtype.rollup', { auditColumns: [] }))).toEqual([['PHYS_PARAM_IGNORED', `/objects/${person}/physicalization/params`]]);
    expect(diags(sub('subtype.split', { surrogateKey: { strategy: 'uuid' } }))).toEqual([['PHYS_PARAM_IGNORED', `/objects/${person}/physicalization/params/surrogateKey`]]);
  });
});

describe('declared FK attributes (D43)', () => {
  // rel_account_loan: obj_account 1:N obj_loan, referenced by att_account_number (STRING).
  const p = doc(productText);
  type Attr = ModelDoc['objects'][number]['attributes'][number];
  const fkAttr: Attr = { id: 'att_acct_no', name: 'Acct no', logicalType: 'string', fkOf: { relationship: 'rel_account_loan' } };
  const withAttr = (a: Attr, objectId = 'obj_loan', m: ModelDoc = p): ModelDoc => ({
    ...m,
    objects: m.objects.map((o) => (o.id === objectId ? { ...o, attributes: [...o.attributes, a] } : o)),
  });
  const pinned: ModelDoc = {
    ...p,
    relationships: p.relationships.map((r) => ({ ...r, physicalization: { params: { fkColumns: [{ end: 'from' as const, attr: 'att_account_number', name: 'acct_no' }] } } })),
  };
  const errs = (m: ModelDoc): string[][] =>
    validateText('model', serialize(m, modelKind), { gate: 'validate' })
      .filter((d) => d.code !== 'PHYSICAL_DRIFT')
      .map((d) => [d.code, d.path]);

  it('physicalizes to the same columns as the equivalent pinned relationship, and re-physicalizing is a no-op', () => {
    const declared = physicalize(withAttr(fkAttr));
    expect(declared.diagnostics).toEqual([]);
    // Same columns; only the order differs: declared keeps its logical place, pinned (generated) follows the key (#223).
    const sorted = (m: ModelDoc) => physicalize(m).physical.map((t) => ({ ...t, columns: [...t.columns].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
    // The declared one also realizes its attribute (D75).
    const want = sorted(pinned);
    Object.assign(want.flatMap((t) => t.columns).find((c) => c.name === 'acct_no')!, { realizes: 'att_acct_no' });
    expect(sorted(withAttr(fkAttr))).toEqual(want);
    const out = physicalizeText(serialize(withAttr(fkAttr), modelKind));
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(codes(out.text)).toEqual([]);
    expect(physicalizeText(out.text)).toEqual({ ok: true, text: out.text, changed: false });
  });

  it('keeps declared FK columns in logical order and puts generated ones after all key columns, whatever the relationship order (#223)', () => {
    const rel = (id: string): ModelDoc['relationships'][number] => ({ ...p.relationships[0]!, id, physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_account_number', name: id }] } } });
    const m = withAttr(fkAttr);
    const place = (extra: object = {}): (string | undefined)[] => {
      // Sorted before and after the declared rel_account_loan; a second key attribute stands last.
      const r = physicalize({
        ...m,
        relationships: [rel('rel_a'), ...m.relationships, rel('rel_z')],
        objects: m.objects.map((o) => (o.id === 'obj_loan' ? { ...o, ...extra } : o)),
      });
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      return r.physical.find((t) => t.id === 'tbl_loan')?.columns.map((c) => c.name);
    };
    expect(place()).toEqual(['loan_id', 'rel_a', 'rel_z', 'principal', 'acct_no']);
    expect(place({ physicalization: { pattern: '1:1', history: 'scd2' } })).toEqual(['loan_sk', 'loan_id', 'rel_a', 'rel_z', 'principal', 'acct_no', 'valid_from', 'valid_to', 'is_current']);
    const loan = m.objects.find((o) => o.id === 'obj_loan')!;
    // A declared FK attribute that is also a key: the generated columns follow it.
    expect(place({ attributes: [loan.attributes[0], { ...fkAttr, keyRole: 'primary' }, ...loan.attributes.slice(1, -1)] })).toEqual(['loan_id', 'acct_no', 'rel_a', 'rel_z', 'principal']);
  });

  it('keeps a declared key attribute in the primary key, NOT NULL', () => {
    const loan = physicalize(withAttr({ ...fkAttr, keyRole: 'primary' })).physical.find((t) => t.id === 'tbl_loan');
    expect(loan?.primaryKey).toEqual(['col_loan__loan_id', 'col_loan__account_number']);
    expect(loan?.columns.find((c) => c.id === 'col_loan__account_number')).toMatchObject({ name: 'acct_no', nullable: false, role: 'foreignKey' });
  });

  it('rejects the wrong side, a bridge, a dangling relationship or key attr, a non-key, a type mismatch and a double declaration', () => {
    const at = '/objects/1/attributes/2';
    const fkOf = (f: Attr['fkOf']): ModelDoc => withAttr({ ...fkAttr, fkOf: f });
    expect(errs(withAttr(fkAttr, 'obj_account'))).toEqual([['FK_ATTRIBUTE_INVALID', '/objects/0/attributes/2/fkOf']]);
    const bridged = { ...withAttr(fkAttr), relationships: p.relationships.map((r) => ({ ...r, cardinality: 'M:N' as const, physicalization: { pattern: 'bridge' as const } })) };
    expect(errs(bridged)).toEqual([['FK_ATTRIBUTE_INVALID', `${at}/fkOf`]]);
    expect(errs(fkOf({ relationship: 'rel_nope' }))).toEqual([['REF_DANGLING', `${at}/fkOf/relationship`]]);
    expect(errs(fkOf({ relationship: 'rel_account_loan', attr: 'att_loan_id' }))).toEqual([['REF_DANGLING', `${at}/fkOf/attr`]]);
    expect(errs(fkOf({ relationship: 'rel_account_loan', attr: 'att_opened_on' }))).toEqual([['FK_ATTRIBUTE_INVALID', `${at}/fkOf`]]);
    expect(errs(withAttr({ ...fkAttr, logicalType: 'date' }))).toEqual([['FK_ATTRIBUTE_INVALID', `${at}/logicalType`]]);
    expect(errs(withAttr(fkAttr, 'obj_loan', pinned))).toEqual([['FK_ATTRIBUTE_INVALID', `${at}/fkOf`]]);
    expect(errs(withAttr({ ...fkAttr, id: 'att_acct_no_2', name: 'Acct no 2' }, 'obj_loan', withAttr(fkAttr)))).toEqual([
      ['FK_ATTRIBUTE_INVALID', '/objects/1/attributes/3/fkOf'],
    ]);
  });

  it('offers no physicalize fix on drift while an engine error makes physicalize refuse, and points at that error (#117)', () => {
    const at = '/objects/1/attributes/2';
    const text = serialize(withAttr({ ...fkAttr, logicalType: 'date' }), modelKind);
    expect(physicalizeText(text)).toMatchObject({ ok: false, errors: [{ code: 'FK_ATTRIBUTE_INVALID', path: `${at}/logicalType` }] });
    const drift = validateText('model', text, { gate: 'check' }).filter((d) => d.code === 'PHYSICAL_DRIFT');
    expect(drift.length).toBeGreaterThan(0);
    for (const d of drift) {
      expect(d.fixes).toBeUndefined();
      expect(d.hint).toBe(`Fix FK_ATTRIBUTE_INVALID at ${at}/logicalType first: stc physicalize refuses while it stands.`);
    }
    // Without the blocking error the same drift offers the fix.
    const ok = validateText('model', serialize(withAttr(fkAttr), modelKind), { gate: 'check' }).filter((d) => d.code === 'PHYSICAL_DRIFT');
    expect(ok.length).toBeGreaterThan(0);
    for (const d of ok) expect(d.fixes).toEqual([{ title: 'Run stc physicalize', ops: [], physicalize: true }]);
  });

  it('updateAttribute sets and unsets fkOf; removeRelationship refuses while it is declared', () => {
    const set = applyOps(
      p,
      [
        { op: 'addAttribute', objectId: 'obj_loan', name: 'Acct no', logicalType: 'string' },
        { op: 'updateAttribute', id: 'att_acct_no', set: { fkOf: { relationship: 'rel_account_loan' } } },
      ],
      modelKind,
    );
    if (!set.ok) throw new Error(JSON.stringify(set.errors));
    expect(applyOps(set.doc, [{ op: 'removeRelationship', id: 'rel_account_loan' }], modelKind)).toMatchObject({ ok: false, errors: [{ code: 'OP_STILL_REFERENCED' }] });
    const unset = applyOps(set.doc, [{ op: 'updateAttribute', id: 'att_acct_no', unset: ['fkOf'] }, { op: 'removeRelationship', id: 'rel_account_loan' }], modelKind);
    expect(unset.ok).toBe(true);
  });
});

describe('identifying links and composite FKs (D75, #217)', () => {
  // Loan 1:N Instalment 1:N Charge 1:N Waiver; each child but the last inherits its parent's whole key through fkOf.
  const text = fx('instalments.model.json');
  const base = doc(text);
  type Obj = ModelDoc['objects'][number];
  type Attr = Obj['attributes'][number];
  const change = (m: ModelDoc, objectId: string, f: (o: Obj) => Obj): ModelDoc => ({ ...m, objects: m.objects.map((o) => (o.id === objectId ? f(o) : o)) });
  const attr = (m: ModelDoc, id: string, set: Partial<Attr>): ModelDoc => ({ ...m, objects: m.objects.map((o) => ({ ...o, attributes: o.attributes.map((a) => (a.id === id ? { ...a, ...set } : a)) })) });
  const rename = (m: ModelDoc, ids: Record<string, string>): ModelDoc => JSON.parse(Object.entries(ids).reduce((s, [a, b]) => s.replaceAll(`"${a}"`, `"${b}"`), JSON.stringify(m))) as ModelDoc;
  const errors = (m: ModelDoc, registry?: RegistryView) => physicalize(m, registry).diagnostics.filter((d) => d.severity === 'error').map((d) => [d.code, d.path]);
  /** `<source>: <table>(<columns>) -> <table>(<columns>)` by name; throws when a reference dangles. */
  const fks = (physical: readonly PhysicalObject[], all: readonly PhysicalObject[] = physical): string[] =>
    physical.flatMap((t) =>
      (t.foreignKeys ?? []).map((f) => {
        const names = (x: PhysicalObject, ids: readonly string[]): string => ids.map((id) => x.columns.find((c) => c.id === id.split(':').at(-1))!.name).join(', ');
        const to = all.find((x) => x.id === f.references.table.split(':').at(-1))!;
        return `${f.realizes}: ${t.name}(${names(t, f.columns)}) -> ${to.name}(${names(to, f.references.columns)})`;
      }),
    );
  const employee = (): ModelDoc => doc(fx('employee.model.json'));
  const chain = [
    'rel_instalment_charge: charge(charged_loan, charged_instalment) -> instalment(loan_no, instalment_no)',
    'rel_loan_instalment: instalment(loan_no) -> loan(loan_no)',
    'rel_charge_waiver: waiver(charged_loan, charged_instalment, charge_no) -> charge(charged_loan, charged_instalment, charge_no)',
  ];

  it('carries the whole key down a chain, with every reference resolving, and matches its golden', () => {
    const out = physicalizeText(text);
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(fks(doc(out.text).physical)).toEqual(chain);
    expectGolden(import.meta.url, 'physical.identifying.instalments.json', out.text);
    expect(codes(out.text)).toEqual([]);
    expect(physicalizeText(out.text)).toEqual({ ok: true, text: out.text, changed: false });
  });

  it.each([
    ['parents first', { rel_loan_instalment: 'rel_a', rel_instalment_charge: 'rel_b', rel_charge_waiver: 'rel_c' }],
    ['children first', { rel_loan_instalment: 'rel_c', rel_instalment_charge: 'rel_b', rel_charge_waiver: 'rel_a' }],
    ['middle first', { rel_loan_instalment: 'rel_b', rel_instalment_charge: 'rel_a', rel_charge_waiver: 'rel_c' }],
  ])('gives the same tables whatever the relationship ID order (%s)', (_, ids) => {
    const m = rename(base, ids);
    expect(errors(m)).toEqual([]);
    expect(fkMappings(m).get(ids.rel_instalment_charge)!.ends[0]!.pairs.map((p) => [p.column, p.references.column, p.name.kind])).toEqual([
      ['charged_loan', 'loan_no', 'fkOf'],
      ['charged_instalment', 'instalment_no', 'fkOf'],
    ]);
    const back = Object.fromEntries(Object.entries(ids).map(([a, b]) => [b, a]));
    expect(rename({ ...m, physical: physicalize(m).physical }, back).physical).toEqual(physicalize(base).physical);
  });

  it('a declared FK column keeps realizing its attribute, and leaving the key changes neither column ID nor name', () => {
    // Only the loan link: nothing references the instalment, so its key may change freely.
    const m: ModelDoc = { ...base, objects: base.objects.filter((o) => o.id === 'obj_loan' || o.id === 'obj_instalment'), relationships: base.relationships.filter((r) => r.id === 'rel_loan_instalment') };
    const instalment = (x: ModelDoc) => physicalize(x).physical.find((t) => t.id === 'tbl_instalment')!;
    const on = instalment(m);
    expect(on.columns[0]).toEqual({ id: 'col_instalment__loan_no', name: 'loan_no', nullable: false, physicalType: 'STRING', realizes: 'att_instalment_loan', role: 'foreignKey' });
    expect(on.primaryKey).toEqual(['col_instalment__loan_no', 'col_instalment__instalment_no']);
    const off = instalment(attr(m, 'att_instalment_loan', { keyRole: undefined }));
    expect(off.primaryKey).toEqual(['col_instalment__instalment_no']);
    expect(off.columns.map((c) => [c.id, c.name])).toEqual(on.columns.map((c) => [c.id, c.name]));
  });

  it('a bridge onto a table with an inherited key carries the whole key', () => {
    const m: ModelDoc = { ...base, relationships: base.relationships.map((r) => (r.id === 'rel_charge_waiver' ? { ...r, cardinality: 'M:N' } : r)) };
    expect(errors(m)).toEqual([]);
    expect(fks(physicalize(m).physical)).toContain('rel_charge_waiver: charge_waiver(charged_loan, charged_instalment, charge_no) -> charge(charged_loan, charged_instalment, charge_no)');
  });

  it('a registry link to a parent in another model carries its inherited key under its final column IDs', () => {
    const customer = doc(customerText);
    const reg = load(fx('registry.json'), registryKind);
    if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
    const link = { ...reg.doc.links[0]!, id: 'lnk_owes', relationship: 'owes', to: 'instalments:obj_instalment' };
    const v = createRegistryView({ ...reg.doc, models: [reg.doc.models[0]!, { id: 'instalments', path: 'instalments.model.json' }], links: [link] }, new Map([['customer', customer], ['instalments', base]]));
    expect(errors(customer, v)).toEqual([]);
    const { physical } = physicalize(customer, v);
    expect(fks(physical, [...physical, ...physicalize(base).physical])).toContain('lnk_owes: owes(loan_no, instalment_no) -> instalment(loan_no, instalment_no)');
  });

  it('a parent with a surrogate key: the declared key attribute references it', () => {
    const sk = change(base, 'obj_loan', (o) => ({ ...o, physicalization: { pattern: '1:1', params: { surrogateKey: { strategy: 'identity' } } } }));
    const m = attr(attr(sk, 'att_instalment_loan', { logicalType: 'bigint', fkOf: { relationship: 'rel_loan_instalment' } }), 'att_charge_loan', { logicalType: 'bigint' });
    expect(errors(m)).toEqual([]);
    expect(fks(physicalize(m).physical)).toEqual([chain[0], 'rel_loan_instalment: instalment(loan_no) -> loan(loan_sk)', chain[2]]);
  });

  it('a parent with history (scd2) is referenced by its inherited business key when the link asks for it', () => {
    const history = change(base, 'obj_instalment', (o) => ({ ...o, physicalization: { pattern: '1:1', history: 'scd2' } }));
    const m: ModelDoc = { ...history, relationships: history.relationships.map((r) => (r.id === 'rel_instalment_charge' ? { ...r, physicalization: { params: { fkReferences: 'businessKey' } } } : r)) };
    expect(physicalize(m).diagnostics.map((d) => d.code)).toEqual(['SCD2_FK_BUSINESS_KEY']);
    expect(fks(physicalize(m).physical)).toEqual(chain);
  });

  it.each(['subtype.rollup', 'subtype.split'] as const)('%s: a child of a kind inherits the root key, itself inherited, and fkOf.attr names it', (pattern) => {
    // Late instalment is a kind of Instalment; charges belong to the kind.
    const kind: Obj = { id: 'obj_late_instalment', name: 'Late instalment', layers: ['logical'], supertype: 'obj_instalment', attributes: [{ id: 'att_days_late', name: 'Days late', logicalType: 'integer' }] };
    const root = change(base, 'obj_instalment', (o) => ({ ...o, physicalization: { pattern } }));
    const m: ModelDoc = { ...root, objects: [...root.objects, kind], relationships: root.relationships.map((r) => (r.id === 'rel_instalment_charge' ? { ...r, from: kind.id } : r)) };
    const out = physicalizeText(serialize(m, modelKind));
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(codes(out.text)).toEqual([]);
    expect(fks(doc(out.text).physical)).toEqual(
      pattern === 'subtype.rollup'
        ? chain
        : [chain[0]!.replace('-> instalment(', '-> late_instalment('), chain[1], 'obj_late_instalment: late_instalment(loan_no, instalment_no) -> instalment(loan_no, instalment_no)', chain[2]],
    );
  });

  it('allows a self-reference outside the key', () => {
    // An instalment that replaces another; rel_a sorts before the link that gives the instalment its loan column.
    const m: ModelDoc = {
      ...change(base, 'obj_instalment', (o) => ({
        ...o,
        attributes: [
          ...o.attributes,
          { id: 'att_replaced_loan', name: 'Replaced loan', logicalType: 'string', fkOf: { relationship: 'rel_a_replaces', attr: 'att_instalment_loan' } },
          { id: 'att_replaced_no', name: 'Replaced no', logicalType: 'integer', fkOf: { relationship: 'rel_a_replaces', attr: 'att_instalment_no' } },
        ],
      })),
      relationships: [...base.relationships, { id: 'rel_a_replaces', name: 'replaces', from: 'obj_instalment', to: 'obj_instalment', cardinality: '1:N' }],
    };
    expect(errors(m)).toEqual([]);
    expect(fks(physicalize(m).physical)).toContain('rel_a_replaces: instalment(replaced_loan, replaced_no) -> instalment(loan_no, instalment_no)');
  });

  it('a self-reference may share part of the key: an attribute that names itself is no loop (D61)', () => {
    const m = employee();
    const { physical, diagnostics } = physicalize(m);
    expect(diagnostics).toEqual([]);
    expect(fks(physical)).toEqual(['rel_manages: employee(org_id, manager_no) -> employee(org_id, employee_no)']);
    expect(physical[0]!.columns.map((c) => [c.name, c.nullable])).toEqual([['org_id', false], ['employee_no', false], ['manager_no', true]]);
  });

  it('warns about a key inherited in a loop, once per loop, and still generates the same tables in any order', () => {
    // Loan's key comes from Instalment, whose loan comes from Loan; the undeclared instalment number is an ordinary FK column.
    const back = attr(base, 'att_loan_no', { fkOf: { relationship: 'rel_back', attr: 'att_instalment_loan' } });
    const m: ModelDoc = { ...back, relationships: [...base.relationships, { id: 'rel_back', name: 'back', from: 'obj_instalment', to: 'obj_loan', cardinality: '1:N' }] };
    const { physical, diagnostics } = physicalize(m);
    expect(diagnostics.map((d) => [d.code, d.severity, d.path, d.objectId])).toEqual([['FK_ATTRIBUTE_LOOP', 'warning', '/objects/1/attributes/0/fkOf', 'att_instalment_loan']]);
    expect(fks(physical)).toEqual(expect.arrayContaining([...chain, 'rel_back: loan(loan_no, instalment_no) -> instalment(loan_no, instalment_no)']));
    for (const [loan, backId] of [['rel_a', 'rel_z'], ['rel_z', 'rel_a']] as const) {
      const r = rename(m, { rel_loan_instalment: loan, rel_back: backId });
      expect(rename({ ...r, physical: physicalize(r).physical }, { [loan]: 'rel_loan_instalment', [backId]: 'rel_back' }).physical.map((t) => t.columns)).toEqual(physical.map((t) => t.columns));
    }
    const off = serialize({ ...m, physical, settings: { ...m.settings, diagnostics: { FK_ATTRIBUTE_LOOP: 'off' } } }, modelKind);
    expect(codes(off)).toEqual([]);
  });

  it('two attributes of one key that swap through a self-reference: a loop, with every reference resolving', () => {
    const m = attr(attr(employee(), 'att_org_id', { fkOf: { relationship: 'rel_manages', attr: 'att_employee_no' } }), 'att_employee_no', { fkOf: { relationship: 'rel_manages', attr: 'att_org_id' } });
    const swapped = attr(m, 'att_manager_no', { fkOf: undefined });
    const { physical, diagnostics } = physicalize(swapped);
    expect(diagnostics.map((d) => d.code)).toEqual(['FK_ATTRIBUTE_LOOP']);
    expect(fks(physical)).toEqual(['rel_manages: employee(employee_no, org_id) -> employee(org_id, employee_no)']);
  });
});

describe('applyModelText: re-physicalize in the same edit (D63, D73)', () => {
  const add = [{ op: 'addAttribute', objectId: 'obj_account', name: 'Nickname', logicalType: 'string' }];

  it('regenerates the physical layer after a logical batch, so validate is clean', () => {
    const r = applyModelText(productText, add, { registry: view() });
    expect(r).toMatchObject({ ok: true, changed: true, physicalized: true, warnings: [] });
    if (!r.ok) return;
    expect(r.text).toBe((physicalizeText(r.text, { registry: view() }) as { text: string }).text);
    expect(validateText('model', r.text, { gate: 'validate', registry: view({ product: r.text }) }).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('skips diagram ops and tag-only object updates (D66: tags never reach the physical layer) unless forced', () => {
    expect(layoutOnly([{ op: 'updateDiagram' }, { op: 'updateObject', set: { tags: ['a'] } }, { op: 'updateObject', unset: ['tags'] }] as never)).toBe(true);
    expect(layoutOnly([{ op: 'updateObject', set: { tags: ['a'], name: 'X' } }] as never)).toBe(false);
    expect(layoutOnly([{ op: 'updateObject', unset: ['tags', 'grain'] }] as never)).toBe(false);
    const stale = applyText('model', productText, add) as { text: string };
    const tags = [{ op: 'updateObject', id: 'obj_account', set: { tags: ['core'] } }];
    expect(applyModelText(stale.text, tags, { registry: view() })).toMatchObject({ ok: true, physicalized: false });
    expect(applyModelText(stale.text, [], { registry: view() }, true)).toMatchObject({ ok: true, changed: true, physicalized: true });
  });

  it('on a refusal keeps the logical edit and the previous physical section, and returns the refusal as warnings', () => {
    const fk = [
      { op: 'addAttribute', objectId: 'obj_loan', name: 'Acct no', logicalType: 'date' },
      { op: 'updateAttribute', id: 'att_acct_no', set: { fkOf: { relationship: 'rel_account_loan' } } },
    ];
    const r = applyModelText(productText, fk, { registry: view() });
    expect(r).toMatchObject({ ok: true, changed: true, physicalized: false, warnings: [{ code: 'FK_ATTRIBUTE_INVALID', severity: 'warning' }] });
    if (!r.ok) return;
    expect(r.text).toBe((applyText('model', productText, fk) as { text: string }).text);
    expect(doc(r.text).physical).toEqual(doc(productText).physical);
  });

  it('a core error rejects the batch', () => {
    expect(applyModelText(productText, [{ op: 'removeObject', id: 'obj_nope' }])).toMatchObject({ ok: false });
  });
});
