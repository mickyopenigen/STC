// What a rename does to table and column names, and the batch that keeps them (D79).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyModelText, load, modelKind, physicalizeText, previewRename, renameEffect } from '../src/index.js';

const parse = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const names = (d: ModelDoc) => d.physical.map((t) => [t.id, t.name, t.columns.map((c) => [c.id, c.name])]);

const attr = (id: string, name: string, extra: object = {}) => ({ id, name, logicalType: 'string', ...extra });
const start = physicalizeText(
  JSON.stringify({
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.11',
    model: { id: 'shop', name: 'Shop' },
    settings: {},
    imports: [],
    vvls: [],
    objects: [
      { id: 'obj_customer', name: 'Customer', layers: ['logical'], physicalization: { pattern: '1:1', history: 'scd2' }, attributes: [attr('att_customer_id', 'Customer id', { keyRole: 'primary' })] },
      { id: 'obj_order', name: 'Order', layers: ['logical'], attributes: [attr('att_order_id', 'Order id', { keyRole: 'primary' }), attr('att_note', 'Note')] },
      { id: 'obj_product', name: 'Product', layers: ['logical'], attributes: [attr('att_product_id', 'Product id', { keyRole: 'primary' })] },
    ],
    relationships: [
      { id: 'rel_places', name: 'Places', from: 'obj_customer', to: 'obj_order', cardinality: '1:N' },
      { id: 'rel_contains', name: 'Contains', from: 'obj_order', to: 'obj_product', cardinality: 'M:N' },
      { id: 'rel_replaces', name: 'Replaces', from: 'obj_product', to: 'obj_product', cardinality: 'M:N' },
    ],
    physical: [],
    diagrams: [],
  }),
);
if (!start.ok) throw new Error(JSON.stringify(start.errors));
const shop = start.text;
const brief = (d: ModelDoc, op: ModelOp) => renameEffect(d, op as never).renames.map((r) => `${r.kind} ${r.table}: ${r.from} -> ${r.to}`);

describe('renameEffect', () => {
  it('lists the element own names first, then foreign key columns in other tables', () => {
    const d = parse(shop);
    expect(brief(d, { op: 'updateObject', id: 'obj_customer', set: { name: 'Client' } })).toEqual([
      'table customer: customer -> client',
      'column customer: customer_sk -> client_sk',
      'column order: customer_sk -> client_sk',
    ]);
    expect(brief(d, { op: 'updateAttribute', id: 'att_order_id', set: { name: 'Order number' } })).toEqual(['column order: order_id -> order_number', 'column contains: order_id -> order_number']);
    expect(brief(d, { op: 'updateRelationship', id: 'rel_contains', set: { name: 'Lists' } })).toEqual(['table contains: contains -> lists']);
  });

  it('is empty when the names stay the same or are not in the physical section yet', () => {
    const d = parse(shop);
    expect(renameEffect(d, { op: 'updateObject', id: 'obj_order', set: { name: 'ORDER' } })).toEqual({ renames: [], keep: [] });
    expect(renameEffect({ ...d, physical: [] }, { op: 'updateObject', id: 'obj_order', set: { name: 'Purchase' } })).toEqual({ renames: [], keep: [] });
  });

  it('without a registry, still lists the foreign key columns of link tables', () => {
    const d = parse(readFileSync(join(import.meta.dirname, '../../../examples/retail-lending/models/customer/customer.model.json'), 'utf8'));
    expect(brief(d, { op: 'updateObject', id: 'obj_customer', set: { name: 'Client' } })).toContain('column holds: customer_sk -> client_sk');
  });

  it('keep on an object with kinds and no pattern leaves how they are stored alone (D78)', () => {
    const r = applyModelText(shop, [{ op: 'addObject', name: 'Web order', layers: ['logical'], fields: { supertype: 'obj_order' } }]);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const d = parse(r.text);
    for (const op of [{ op: 'updateObject', id: 'obj_order', set: { name: 'Purchase' } }, { op: 'updateAttribute', id: 'att_order_id', set: { name: 'Purchase id' } }] as const) {
      const { keep } = renameEffect(d, op);
      expect(keep).toMatchObject([{ target: 'obj_order', physicalization: { pattern: 'subtype.split' } }]);
      const after = applyModelText(r.text, [op, ...keep]);
      expect(after.ok && parse(after.text).physical).toEqual(d.physical);
    }
  });

  it('keep merges into the settings that are already there', () => {
    const d = parse(shop);
    d.objects[1]!.physicalization = { pattern: '1:1', params: { tableName: 'ORD', columns: [{ attr: 'att_note', physicalType: 'CHAR(2)' }] } };
    expect(renameEffect(d, { op: 'updateAttribute', id: 'att_note', set: { name: 'Remark' } }).keep).toEqual([
      { op: 'setPhysicalization', target: 'obj_order', physicalization: { pattern: '1:1', params: { tableName: 'ORD', columns: [{ attr: 'att_note', physicalType: 'CHAR(2)', physicalName: 'note' }] } } },
    ]);
  });

  // The promise behind "Keep the name": nothing deployed is renamed, whatever pattern the object uses, in one batch.
  const root = join(import.meta.dirname, '../../../examples/retail-lending/models');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.model.json')).sort();
  const fixtures = join(import.meta.dirname, 'fixtures/physicalize');
  const cases = [
    ['shop', shop],
    ...files.map((f) => [f, readFileSync(join(root, f), 'utf8')]),
    ...readdirSync(fixtures).filter((f) => f.endsWith('.model.json')).sort().flatMap((f) => {
      const text = readFileSync(join(fixtures, f), 'utf8');
      const keyed = JSON.stringify({ ...JSON.parse(text), settings: { ...JSON.parse(text).settings, surrogateKey: { strategy: 'identity' } } });
      return [[f, text], [`${f}, a table per kind`, text.replaceAll('subtype.rollup', 'subtype.split')], [`${f}, surrogate keys`, keyed], [`${f}, a table per kind, surrogate keys`, keyed.replaceAll('subtype.rollup', 'subtype.split')]];
    }),
  ] as [string, string][];
  it.each(cases)('%s: keep leaves every table and column name as it was', (_, text) => {
    const fresh = physicalizeText(text);
    const base = fresh.ok ? fresh.text : text; // a model with links needs its registry; its stored section is current
    const d = parse(base);
    const ops = [
      ...d.objects.flatMap((o) => [{ op: 'updateObject', id: o.id }, ...o.attributes.map((a) => ({ op: 'updateAttribute', id: a.id }))]),
      ...d.relationships.map((r) => ({ op: 'updateRelationship', id: r.id })),
    ].map((o) => ({ ...o, set: { name: 'Zebra crossing' } }) as Parameters<typeof renameEffect>[1]);
    let renamed = 0;
    for (const op of ops) {
      const { renames, keep } = renameEffect(d, op);
      if (!renames.length) continue;
      renamed++;
      expect(previewRename(d, [op, ...keep]), op.id).toEqual([]);
      if (!fresh.ok) continue;
      const r = applyModelText(base, [op, ...keep], {}, 'required');
      if (!r.ok) throw new Error(`${op.id}: ${JSON.stringify(r.errors)}`);
      expect(names(parse(r.text)), op.id).toEqual(names(d));
      expect(r.warnings, op.id).toEqual(applyModelText(base, [op], {}).ok ? (applyModelText(base, [op], {}) as typeof r).warnings : []);
    }
    if (d.physical.length) expect(renamed).toBeGreaterThan(0);
  });
});
