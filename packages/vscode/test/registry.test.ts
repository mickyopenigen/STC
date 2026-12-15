import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspaceRegistry, type ReadText } from '../src/registry.js';
import { MODELS } from './fake.js';

const disk: ReadText = (p) => readFile(p, 'utf8').catch(() => undefined);

describe('workspaceRegistry', () => {
  it('finds registry.json above a model and loads every registered model', async () => {
    const reg = await workspaceRegistry(join(MODELS, 'customer'), disk);
    expect(reg?.path).toBe(join(MODELS, 'registry.json'));
    expect(reg?.view.modelIds()).toEqual(['customer', 'product', 'reference']);
    expect(reg?.view.model('product')?.model.id).toBe('product');
  });

  it('reads an open dirty document in place of the file on disk', async () => {
    const product = join(MODELS, 'product/product.model.json');
    const dirty = (await disk(product))!.replace('"name": "Product"', '"name": "Product (unsaved)"');
    const reg = await workspaceRegistry(join(MODELS, 'customer'), (p) => (p === product ? Promise.resolve(dirty) : disk(p)));
    expect(reg?.view.model('product')?.model.name).toBe('Product (unsaved)');
  });

  it('is undefined when no registry is found', async () => {
    expect(await workspaceRegistry(join(MODELS, 'customer'), async () => undefined)).toBeUndefined();
  });
});
