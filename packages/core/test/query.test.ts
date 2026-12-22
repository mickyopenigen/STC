import { readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyOps as applyOpsFn, applyText, createRegistryView, load, modelKind, physicalizeText, registryKind } from '../src/index.js';
import { diagramView, drivenBy, fkMappings, vvlKey, vvlUsage, vvlUsesElsewhere } from '../src/query/index.js';

const models = new URL('../../../examples/retail-lending/models/', import.meta.url);
const reg = load(readFileSync(new URL('registry.json', models), 'utf8'), registryKind);
if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
const texts = new Map(reg.doc.models.map((m) => [m.id, readFileSync(new URL(m.path, models), 'utf8')]));
const docOf = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const docs = new Map([...texts].map(([id, t]) => [id, docOf(t)]));
const registry = createRegistryView(reg.doc, docs);
const customer = docs.get('customer')!;
const product = docs.get('product')!;

describe('vvlUsage', () => {
  it('finds uses of every VVL across the registry, keyed by qualified ref', () => {
    const usage = vvlUsage(docs.get('reference')!, registry);
    expect(Object.fromEntries([...usage].map(([k, us]) => [k, us.map((u) => `${u.modelId}:${u.attributeId} ${u.path}`)]))).toEqual({
      'reference:vvl_country': ['customer:att_country /objects/0/attributes/4/vvlRef'],
      'reference:vvl_currency': ['product:att_currency /objects/0/attributes/2/vvlRef'],
      'reference:vvl_product_type': ['product:att_product_type /objects/1/attributes/1/vvlRef'],
    });
  });

  it('sees only the given model without a registry, and prefers the in-flight doc over the registry copy', () => {
    expect([...vvlUsage(product).keys()]).toEqual(['reference:vvl_currency', 'reference:vvl_product_type']);
    const r = applyText('model', texts.get('product')!, [{ op: 'updateAttribute', id: 'att_currency', unset: ['vvlRef'] }]);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const usage = vvlUsage(docOf(r.text), registry);
    expect(usage.has('reference:vvl_currency')).toBe(false);
    expect(usage.get('reference:vvl_country')).toHaveLength(1);
  });

  it('names where other registered models use this one\'s VVLs, including an import no attribute uses', () => {
    const reference = docs.get('reference')!;
    const product = structuredClone(docs.get('product')!);
    product.imports = [{ model: 'reference', vvls: ['vvl_country', 'vvl_currency', 'vvl_product_type'] }];
    const uses = vvlUsesElsewhere(reference, createRegistryView(reg.doc, new Map(docs).set('product', product)));
    expect(uses).toEqual([
      { vvlId: 'vvl_country', modelId: 'customer', modelName: 'Customer', objectName: 'Address', attributeName: 'Country', path: '/objects/0/attributes/4/vvlRef' },
      { vvlId: 'vvl_currency', modelId: 'product', modelName: 'Product', objectName: 'Account', attributeName: 'Currency', path: '/objects/0/attributes/2/vvlRef' },
      { vvlId: 'vvl_product_type', modelId: 'product', modelName: 'Product', objectName: 'Loan', attributeName: 'Product type', path: '/objects/1/attributes/1/vvlRef' },
      { vvlId: 'vvl_country', modelId: 'product', modelName: 'Product', path: '/imports/0/vvls/0' },
    ]);
    expect(vvlUsesElsewhere(product, registry)).toEqual([]);
  });

  it('keys a local or qualified ref the same way', () => {
    expect(vvlKey('reference', 'vvl_country')).toBe('reference:vvl_country');
    expect(vvlKey('customer', 'reference:vvl_country')).toBe('reference:vvl_country');
  });
});

describe('drivenBy', () => {
  it('traces a 1:1 table and its attribute column to the logical object and attribute', () => {
    expect(drivenBy(product, 'tbl_account')).toEqual({
      element: { id: 'tbl_account', path: '/physical/0' },
      pattern: '1:1',
      sources: [{ file: 'model', modelId: 'product', id: 'obj_account', path: '/objects/0' }],
      params: [],
    });
    expect(drivenBy(product, 'col_account__currency')).toEqual({
      element: { id: 'col_account__currency', path: '/physical/0/columns/2' },
      pattern: '1:1',
      sources: [{ file: 'model', modelId: 'product', id: 'att_currency', path: '/objects/0/attributes/2' }],
      params: [],
    });
  });

  it('traces SCD2 role columns to the object and its physicalization setting', () => {
    const got = drivenBy(customer, 'col_customer__valid_from')!;
    expect(got.role).toBe('validFrom');
    expect(got.pattern).toBe('scd2');
    expect(got.sources.map((s) => s.id)).toEqual(['obj_customer']);
    expect(got.params).toEqual([{ file: 'model', modelId: 'customer', id: 'obj_customer', path: '/objects/1/physicalization' }]);
  });

  it('traces an FK column to its relationship, and a link bridge to the registry when given one', () => {
    const fk = drivenBy(product, 'col_loan__account_number')!;
    expect(fk.role).toBe('foreignKey');
    expect(fk.sources).toEqual([{ file: 'model', modelId: 'product', id: 'rel_account_loans', path: '/relationships/0' }]);

    const link = { file: 'registry', id: 'lnk_holds', path: '/links/0' };
    expect(drivenBy(customer, 'tbl_holds', registry)).toMatchObject({ sources: [link], params: [{ ...link, path: '/links/0/physicalization' }] });
    expect(drivenBy(customer, 'tbl_holds')!.sources).toEqual([]);
  });

  it('points at column overrides, partition keys and FK name pins', () => {
    const ops = [
      {
        op: 'setPhysicalization',
        target: 'obj_address',
        physicalization: { pattern: '1:1', params: { partitionBy: ['att_country'], columns: [{ attr: 'att_city', physicalName: 'town' }] } },
      },
      {
        op: 'setPhysicalization',
        target: 'rel_customer_address',
        physicalization: { pattern: 'bridge', params: { fkColumns: [{ end: 'to', attr: 'att_address_id', name: 'addr_id' }] } },
      },
    ];
    const applied = applyText('model', texts.get('customer')!, ops, { registry });
    if (!applied.ok) throw new Error(JSON.stringify(applied.errors));
    const phys = physicalizeText(applied.text, { registry });
    if (!phys.ok) throw new Error(JSON.stringify(phys.errors));
    const doc = docOf(phys.text);

    expect(drivenBy(doc, 'col_address__city')!.params.map((p) => p.path)).toEqual(['/objects/0/physicalization/params/columns/0']);
    expect(drivenBy(doc, 'col_address__country')!.params.map((p) => p.path)).toEqual(['/objects/0/physicalization/params/partitionBy/0']);
    const pinned = doc.physical.find((t) => t.id === 'tbl_customer_address')!.columns.find((c) => c.name === 'addr_id')!;
    expect(drivenBy(doc, pinned.id)!.params.map((p) => p.path)).toEqual(['/relationships/0/physicalization/params/fkColumns/0']);
    expect(drivenBy(doc, 'col_customer_address__customer_sk')!.params.map((p) => p.path)).toEqual(['/relationships/0/physicalization']);
  });

  it('returns undefined for anything not in the physical layer', () => {
    expect(drivenBy(customer, 'obj_customer')).toBeUndefined();
    expect(drivenBy(customer, 'col_nope')).toBeUndefined();
  });
});

describe('structural sharing in apply', () => {
  // 500 objects x 20 attributes, all on one diagram: the editor's large-model case (P1 criterion 7).
  const base = docOf(readFileSync(new URL('./fixtures/docs/model.json', import.meta.url), 'utf8'));
  const big: ModelDoc = {
    ...base,
    vvls: [],
    relationships: [],
    physical: [],
    objects: Array.from({ length: 500 }, (_, i) => ({
      id: `obj_o${String(i).padStart(3, '0')}`,
      name: `O${i}`,
      layers: ['logical'],
      attributes: Array.from({ length: 20 }, (_, j) => ({ id: `att_o${i}_a${j}`, name: `A${j}`, logicalType: 'string' as const })),
    })),
    diagrams: [{ id: 'dgm_main', name: 'Main', nodes: Array.from({ length: 500 }, (_, i) => ({ ref: `obj_o${String(i).padStart(3, '0')}`, x: i * 20, y: 0 })) }],
  };
  const before = modelKind.normalize(big);

  it('normalize returns an already-normalized doc as the same reference', () => {
    expect(modelKind.normalize(before)).toBe(before);
  });

  it.each([
    ['updateAttribute', { op: 'updateAttribute', id: 'att_o250_a3', set: { description: 'x' } }],
    ['addAttribute', { op: 'addAttribute', objectId: 'obj_o250', name: 'New', logicalType: 'string' }],
    ['updateObject', { op: 'updateObject', id: 'obj_o250', set: { description: 'x' } }],
  ] as const)('%s copies only the touched object', (_, op) => {
    const r = applyOpsOk(before, [op]);
    let shared = 0;
    r.objects.forEach((o, i) => {
      if (o === before.objects[i]) shared++;
    });
    expect(shared).toBe(499);
    expect(r.objects[250]).not.toBe(before.objects[250]);
    expect(r.diagrams).toBe(before.diagrams);
    expect(r.settings).toBe(before.settings);
    expect(r.imports).toBe(before.imports);
  });

  it('a layout op shares every object and copies only moved nodes', () => {
    const nodes = before.diagrams[0]!.nodes.map((n, i) => (i === 7 ? { ...n, x: n.x + 33 } : n));
    const r = applyOpsOk(before, [{ op: 'setLayout', diagramId: 'dgm_main', nodes }]);
    expect(r.objects).toBe(before.objects);
    expect(r.diagrams[0]!.nodes[7]!.x).toBe(before.diagrams[0]!.nodes[7]!.x + 40);
    expect(r.diagrams[0]!.nodes.filter((n, i) => n === nodes[i])).toHaveLength(499);
  });
});

function applyOpsOk(doc: ModelDoc, ops: readonly object[]): ModelDoc {
  // Through the engine (validate, apply, normalize, final-state rules), as applyText does after load.
  const r = applyOpsFn(doc, ops as never, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
}

describe('@stc/core/query entry', () => {
  it('imports nothing that pulls in the schema validators (the canvas bundles it)', () => {
    const src = readFileSync(new URL('../src/query/index.ts', import.meta.url), 'utf8');
    const imports = [...src.matchAll(/^import (type )?.* from '([^']+)';$/gm)].map((m) => `${m[1] ?? ''}${m[2]}`);
    // physicalize (for fkMappings) reaches only pure engine modules, none of them the validators.
    expect(imports).toEqual(['type @stc/schema', '../ids/refs.js', '../physicalize/engine.js', '../physicalize/patterns/bridge.js', 'type ../registry/view.js', '../validate/codes.js']);
  });
});

describe('fkMappings', () => {
  type Rel = ModelDoc['relationships'][number];
  const withRel = (d: ModelDoc, set: Partial<Rel>): ModelDoc => ({ ...d, relationships: d.relationships.map((r) => ({ ...r, ...set })) });
  const withSettings = (d: ModelDoc, settings: ModelDoc['settings']): ModelDoc => ({ ...d, settings: { ...d.settings, ...settings } });
  const pairs = (d: ModelDoc) =>
    fkMappings(d)
      .get('rel_account_loans')!
      .ends.flatMap((e) => e.pairs.map((p) => `${e.end} ${p.column} -> ${e.table}.${p.references.column} ${p.key.kind}/${p.name.kind}`));

  it('business key: loan.account_number references Account’s primary-key attribute, nullable unless toOptional is false', () => {
    expect(fkMappings(product).get('rel_account_loans')).toEqual({
      table: 'loan',
      bridge: false,
      ends: [
        {
          end: 'from',
          object: 'obj_account',
          table: 'account',
          pairs: [
            {
              column: 'account_number',
              type: 'STRING',
              nullable: true,
              references: { column: 'account_number', type: 'STRING' },
              key: { kind: 'businessKey', attr: 'att_account_number' },
              name: { kind: 'derived' },
            },
          ],
        },
      ],
      identifying: 'no',
      keyAttributes: [],
    });
    expect(fkMappings(withRel(product, { toOptional: false })).get('rel_account_loans')!.ends[0]!.pairs[0]!.nullable).toBe(false);
  });

  it('surrogate key (identity and uuid) with fkReferences either way, as a setting or a relationship override', () => {
    const identity = withSettings(product, { surrogateKey: { strategy: 'identity' } });
    expect(pairs(identity)).toEqual(['from account_sk -> account.account_sk surrogateKey/derived']);
    expect(pairs(withSettings(identity, { fkReferences: 'businessKey' }))).toEqual(['from account_number -> account.account_number businessKey/derived']);
    const uuid = withSettings(product, { surrogateKey: { strategy: 'uuid' }, fkReferences: 'businessKey' });
    expect(pairs(uuid)).toEqual(['from account_number -> account.account_number businessKey/derived']);
    expect(pairs(withRel(uuid, { physicalization: { params: { fkReferences: 'surrogateKey' } } }))).toEqual(['from account_sk -> account.account_sk surrogateKey/derived']);
  });

  it('a pinned name, and an attribute declared with fkOf', () => {
    const pinned = withRel(product, { physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_account_number', name: 'acct_no' }] } } });
    expect(pairs(pinned)).toEqual(['from acct_no -> account.account_number businessKey/pinned']);
    const declared: ModelDoc = {
      ...product,
      objects: product.objects.map((o) =>
        o.id === 'obj_loan' ? { ...o, attributes: [...o.attributes, { id: 'att_acct_no', name: 'Acct no', logicalType: 'string' as const, fkOf: { relationship: 'rel_account_loans' } }] } : o,
      ),
    };
    expect(fkMappings(declared).get('rel_account_loans')!.ends[0]!.pairs[0]!.name).toEqual({ kind: 'fkOf', attr: 'att_acct_no' });
    expect(pairs(declared)).toEqual(['from acct_no -> account.account_number businessKey/fkOf']);
  });

  it('M:N: a bridge table with an FK to each end', () => {
    const m = fkMappings(withRel(product, { cardinality: 'M:N' })).get('rel_account_loans')!;
    expect([m.table, m.bridge]).toEqual(['account_loans', true]);
    expect(m.ends.map((e) => [e.end, e.object, e.pairs.map((p) => `${p.column} -> ${e.table}.${p.references.column}`)])).toEqual([
      ['from', 'obj_account', ['account_number -> account.account_number']],
      ['to', 'obj_loan', ['loan_id -> loan.loan_id']],
    ]);
  });

  it('composite key: one pair per primary-key attribute', () => {
    const composite: ModelDoc = {
      ...product,
      objects: product.objects.map((o) =>
        o.id === 'obj_account' ? { ...o, attributes: o.attributes.map((a) => (a.id === 'att_opened_on' ? { ...a, keyRole: 'primary' as const, nullable: false } : a)) } : o,
      ),
    };
    expect(pairs(composite)).toEqual(['from account_number -> account.account_number businessKey/derived', 'from opened_on -> account.opened_on businessKey/derived']);
  });

  it('ignores a stale stored physical section, and has no entry when no FK can be derived', () => {
    expect(pairs({ ...product, physical: [] })).toEqual(pairs(product));
    const noKey: ModelDoc = { ...product, objects: product.objects.map((o) => (o.id === 'obj_account' ? { ...o, attributes: o.attributes.map((a) => ({ ...a, keyRole: undefined })) } : o)) };
    expect(fkMappings(noKey).has('rel_account_loans')).toBe(false);
  });
});

describe('diagramView (D66)', () => {
  const empty = JSON.stringify({ $schema: 'https://schemas.stc.invalid/model.schema.v1.json', formatVersion: '1.11', model: { id: 'lending', name: 'Lending' }, settings: {}, imports: [], vvls: [], objects: [], relationships: [], physical: [], diagrams: [] });
  const obj = (name: string, tags?: string[]): object[] => [
    { op: 'addObject', name, layers: ['logical'], ...(tags ? { fields: { tags } } : {}) },
    { op: 'addAttribute', objectId: `obj_${name.toLowerCase()}`, name: `${name} id`, logicalType: 'uuid', fields: { keyRole: 'primary', nullable: false } },
  ];
  const a = applyText('model', empty, [
    ...obj('Customer', ['core']),
    ...obj('Loan', ['lending', 'core']),
    ...obj('Product', ['catalog']),
    ...obj('Note'),
    { op: 'addRelationship', name: 'holds', from: 'obj_customer', to: 'obj_loan', cardinality: '1:N' },
    { op: 'addRelationship', name: 'offers', from: 'obj_loan', to: 'obj_product', cardinality: 'M:N' },
  ]);
  if (!a.ok) throw new Error(JSON.stringify(a.errors));
  const p = physicalizeText(a.text);
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  const doc = docOf(p.text);
  const view = (tags?: string[]) => {
    const v = diagramView(doc, tags && { tags });
    return { objects: [...v.objects], tables: [...v.tables].sort(), relationships: [...v.relationships], stubs: v.stubs };
  };

  it('no diagram or an empty filter shows everything', () => {
    const all = view();
    expect(all.objects).toEqual(['obj_customer', 'obj_loan', 'obj_note', 'obj_product']);
    expect(all.tables).toEqual(['tbl_customer', 'tbl_loan', 'tbl_note', 'tbl_offers', 'tbl_product']);
    expect(all.relationships).toEqual(['rel_holds', 'rel_offers']);
    expect(all.stubs).toEqual([]);
    expect(view([])).toEqual(all);
  });

  it('shows objects with any tag; one-ended relationships are stubs; a bridge needs both ends', () => {
    expect(view(['core'])).toEqual({
      objects: ['obj_customer', 'obj_loan'],
      tables: ['tbl_customer', 'tbl_loan'],
      relationships: ['rel_holds'],
      stubs: [{ relationship: 'rel_offers', shown: 'obj_loan', other: 'obj_product' }],
    });
    expect(view(['lending', 'catalog'])).toEqual({
      objects: ['obj_loan', 'obj_product'],
      tables: ['tbl_loan', 'tbl_offers', 'tbl_product'],
      relationships: ['rel_offers'],
      stubs: [{ relationship: 'rel_holds', shown: 'obj_loan', other: 'obj_customer' }],
    });
    expect(view(['nothing'])).toEqual({ objects: [], tables: [], relationships: [], stubs: [] });
  });
});
