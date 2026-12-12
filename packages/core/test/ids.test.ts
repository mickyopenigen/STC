import { describe, expect, it } from 'vitest';
import { parseRef, qualifyRef, slugify, uniqueId } from '../src/index.js';

describe('slugify', () => {
  it.each([
    ['Customer Address', 'customer_address'],
    ['  Loan--Account (v2) ', 'loan_account_v2'],
    ['Crème Brûlée', 'creme_brulee'],
    ['Straße Æsir Øre Łódź', 'strasse_aesir_ore_lodz'],
    ['İSTANBUL ıIi', 'istanbul_iii'],
    ['ＦＵＬＬ　ｗｉｄｔｈ', 'full_width'],
    ['数据', 'unnamed'],
    ['', 'unnamed'],
  ])('%j -> %j', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe('uniqueId', () => {
  it('adds a numeric suffix on collision', () => {
    const taken = new Set(['obj_customer', 'obj_customer_2']);
    expect(uniqueId('obj', 'Address', taken)).toBe('obj_address');
    expect(uniqueId('obj', 'Customer', taken)).toBe('obj_customer_3');
  });
});

describe('refs', () => {
  it('parses local and qualified refs', () => {
    expect(parseRef('obj_customer')).toEqual({ modelId: null, id: 'obj_customer' });
    expect(parseRef('product:obj_account')).toEqual({ modelId: 'product', id: 'obj_account' });
    expect(qualifyRef('product', 'obj_account')).toBe('product:obj_account');
  });
});
