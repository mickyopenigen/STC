import { readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { applyText, createRegistryView, load, modelKind, physicalizeText, registryKind, serialize, validateText } from '../src/index.js';

const root = new URL('../../../examples/', import.meta.url);
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')).map((f) => f.split(sep).join('/')).sort();
const read = (f: string): string => readFileSync(new URL(f, root), 'utf8');

const models = new URL('retail-lending/models/', root);
const regText = readFileSync(new URL('registry.json', models), 'utf8');
const reg = load(regText, registryKind);
if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
const texts = new Map(reg.doc.models.map((m) => [m.id, readFileSync(new URL(m.path, models), 'utf8')]));
const docs = new Map(
  [...texts].map(([id, t]): [string, ModelDoc] => {
    const r = load(t, modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return [id, r.doc];
  }),
);
const registry = createRegistryView(reg.doc, docs);

describe('examples', () => {
  it('finds the registry and every registered model', () => {
    expect(files).toEqual([
      'retail-lending/models/customer/customer.model.json',
      'retail-lending/models/product/product.model.json',
      'retail-lending/models/reference/reference.model.json',
      'retail-lending/models/registry.json',
    ]);
  });

  it.each(files)('%s round-trips byte-identically', (f) => {
    const text = read(f);
    const kind = f.endsWith('registry.json') ? registryKind : modelKind;
    const r = load(text, kind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(serialize(r.doc, kind)).toBe(text);
  });

  it('the registry validates clean', () => {
    expect(validateText('registry', regText, { gate: 'check', registry })).toEqual([]);
  });

  it.each([...texts.keys()])('%s validates clean with the registry and its physical section is current', (id) => {
    const text = texts.get(id)!;
    expect(validateText('model', text, { gate: 'check', registry })).toEqual([]);
    expect(physicalizeText(text, { registry })).toEqual({ ok: true, text, changed: false });
  });

  it('the holds link is a bridge in customer referencing product:tbl_account', () => {
    const holds = docs.get('customer')!.physical.find((t) => t.id === 'tbl_holds');
    expect(holds?.realizes).toEqual(['lnk_holds']);
    expect(holds?.foreignKeys?.map((k) => k.references.table)).toEqual(['tbl_customer', 'product:tbl_account']);
  });

  it('checks VVL imports against the doc being applied, not the stale registered copy', () => {
    // The registered product has the import; drop it from the text and add it back in the same batch.
    const bare = serialize({ ...docs.get('product')!, imports: [] }, modelKind);
    const r = applyText(
      'model',
      bare,
      [
        { op: 'addImport', model: 'reference', vvls: ['vvl_currency', 'vvl_product_type'] },
        { op: 'addAttribute', objectId: 'obj_loan', name: 'Loan currency', logicalType: 'string', fields: { vvlRef: 'reference:vvl_currency' } },
      ],
      { registry: createRegistryView(reg.doc, new Map([...docs, ['product', { ...docs.get('product')!, imports: [] }]])) },
    );
    expect(r.ok).toBe(true);
  });
});
