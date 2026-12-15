import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { createRng, sha256Hex } from '../src/index.js';

describe('sha256Hex', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ])('FIPS 180-4 vector %j', (text, hex) => {
    expect(sha256Hex(text)).toBe(hex);
  });

  it('matches node:crypto on the UTF-8 bytes of any string (block boundaries, astral and lone surrogates)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (s) => sha256Hex(s) === createHash('sha256').update(s, 'utf8').digest('hex')),
      { numRuns: 500 },
    );
  });
});

describe('createRng (xoshiro128** seeded by sha256)', () => {
  const take = (n: number, f: () => number): number[] => Array.from({ length: n }, f);

  it('pins the first outputs per seed, so any change to the algorithm is deliberate', () => {
    const rows = ['', 'seed-1', 'retail-lending'].map((seed) => {
      const r = createRng(seed);
      return { seed, u32: take(8, r.u32), fork: take(4, r.fork('scn_matured_loan').u32), int: take(8, () => r.int(-3, 3)) };
    });
    expectGolden(import.meta.url, 'rng.first-outputs.json', `${JSON.stringify(rows, null, 2)}\n`);
  });

  it('is reproducible per seed and differs across seeds', () => {
    expect(take(50, createRng('a').u32)).toEqual(take(50, createRng('a').u32));
    expect(take(50, createRng('a').u32)).not.toEqual(take(50, createRng('b').u32));
  });

  it('fork depends on the seed and label only, not on how far the parent was consumed', () => {
    const a = createRng('s');
    const b = createRng('s');
    take(17, b.u32);
    expect(take(10, a.fork('x').u32)).toEqual(take(10, b.fork('x').u32));
    expect(take(10, a.fork('x').u32)).not.toEqual(take(10, a.fork('y').u32));
    expect(take(10, a.fork('x').u32)).not.toEqual(take(10, a.u32));
  });

  it('keeps u32, float and int in range', () => {
    const r = createRng('range');
    for (const x of take(2000, r.u32)) expect(Number.isInteger(x) && x >= 0 && x < 2 ** 32).toBe(true);
    for (const x of take(2000, r.float)) expect(x >= 0 && x < 1).toBe(true);
    const seen = new Set(take(2000, () => r.int(-2, 2)));
    expect([...seen].sort((x, y) => x - y)).toEqual([-2, -1, 0, 1, 2]);
    expect(r.int(7, 7)).toBe(7);
    expect(r.int(0, 2 ** 32 - 1)).toBeLessThan(2 ** 32);
  });

  it.each([
    [3, 2],
    [0.5, 2],
    [0, 2 ** 32],
  ])('rejects int(%s, %s)', (lo, hi) => {
    expect(() => createRng('x').int(lo, hi)).toThrow(RangeError);
  });
});
