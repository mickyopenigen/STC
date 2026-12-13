import { readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyOps as applyOpsFn, applyText, createRegistryView, load, modelKind, physicalizeText, registryKind } from '../src/index.js';
import { drivenBy, vvlKey, vvlUsage } from '../src/query/index.js';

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
    expect(imports).toEqual(['type @stc/schema', '../ids/refs.js', 'type ../registry/view.js', '../validate/codes.js']);
  });
});
