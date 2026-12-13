import { readFileSync } from 'node:fs';
import type { ModelDoc, PhysicalObject } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import {
  ENGINE_VERSION,
  applyText,
  createRegistryView,
  load,
  modelKind,
  physicalize,
  physicalizeText,
  registryKind,
  serialize,
  validateText,
  type DocumentKind,
  type RegistryView,
} from '../src/index.js';
import { physicalName, tableName } from '../src/physicalize/naming.js';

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
    expect(loan?.columns.at(-1)).toEqual({ id: 'col_loan__account_number', name: 'account_number', nullable: true, physicalType: 'STRING', role: 'foreignKey' });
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
    expect(diags({ fkColumns: [{ end: 'from', name: 'Cust-SK' }] })).toEqual([['NAMING_VIOLATION', at(0, '/name')]]);
  });

  it('pins the bridge table name without changing its ID, for a relationship and for the holds link', () => {
    expect(physicalize(c, view()).physical.find((t) => t.id === 'tbl_customer_address')?.name).toBe('customer_address_xref');
    const t = physicalize(c, linkView({ tableName: 'customer_account_holding' })).physical.find((x) => x.realizes[0] === 'lnk_holds');
    expect([t?.id, t?.name]).toEqual(['tbl_holds', 'customer_account_holding']);
  });

  it('checks a pinned table name against the naming standard and rejects it off a bridge', () => {
    const bad = withRel(c, { tableName: 'Customer-Address' });
    expect(physicalize(bad, view()).diagnostics.map((d) => [d.code, d.path])).toEqual([['NAMING_VIOLATION', '/relationships/0/physicalization/params/tableName']]);
    const p = doc(productText);
    const fk = { ...p, relationships: p.relationships.map((r) => ({ ...r, physicalization: { params: { tableName: 'x' } } })) };
    expect(physicalize(fk).diagnostics.map((d) => [d.code, d.path])).toEqual([['PHYS_PARAM_INVALID', '/relationships/0/physicalization/params/tableName']]);
  });

  it("makes customer drift when product:obj_account's surrogate key changes type", () => {
    const sk = (strategy: string): string => productText.replace('"settings": {', `"settings": {\n    "surrogateKey": {\n      "strategy": "${strategy}"\n    },`);
    const synced = physicalizeText(customerText, { registry: view({ product: sk('identity') }) });
    if (!synced.ok) throw new Error(JSON.stringify(synced.errors));
    expect(codes(synced.text, view({ product: sk('identity') }))).toEqual([]);
    expect(codes(synced.text, view({ product: sk('uuid') }))).toEqual([
      { code: 'PHYSICAL_DRIFT', path: '/physical/3/columns/1/physicalType', objectId: 'col_holds__account_sk' },
    ]);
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
