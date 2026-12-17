import { sha256Words } from './sha256.js';

/** ISO-8601 UTC timestamps. Injected by the I/O shell; core never reads the system clock. */
export interface Clock {
  now(): string;
}

/** Seeded PRNG. The same seed gives the same sequence on every platform (integer-only arithmetic). */
export interface Rng {
  /** Uniform integer in [0, 2^32). */
  u32(): number;
  /** Uniform float in [0, 1), 32 bits of precision. */
  float(): number;
  /** Uniform integer in [lo, hi], both inclusive; unbiased (rejection sampling). */
  int(lo: number, hi: number): number;
  /** An independent stream that depends only on this Rng's seed and `label`, not on how far it has been consumed. */
  fork(label: string): Rng;
}

/**
 * xoshiro128** (Blackman & Vigna), state = the first four words of sha256(seed). Pinned: changing the algorithm or
 * the seeding changes every generated dataset, so the golden test in rng.test.ts must fail first.
 */
export function createRng(seed: string): Rng {
  const s = sha256Words(seed).slice(0, 4);
  const rotl = (x: number, k: number): number => (x << k) | (x >>> (32 - k));
  const u32 = (): number => {
    const result = Math.imul(rotl(Math.imul(s[1]!, 5), 7), 9) >>> 0;
    const t = s[1]! << 9;
    s[2] = s[2]! ^ s[0]!;
    s[3] = s[3]! ^ s[1]!;
    s[1] = s[1]! ^ s[2]!;
    s[0] = s[0]! ^ s[3]!;
    s[2] = s[2]! ^ t;
    s[3] = rotl(s[3]!, 11);
    return result;
  };
  return {
    u32,
    float: () => u32() / 0x100000000,
    int(lo, hi) {
      if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi < lo || hi - lo >= 0x100000000) {
        throw new RangeError(`Rng.int needs integers lo <= hi with hi - lo < 2^32 (got ${lo}, ${hi}).`);
      }
      const span = hi - lo + 1;
      // Reject the top partial bucket so every value is equally likely.
      const limit = 0x100000000 - (0x100000000 % span);
      let x = u32();
      while (x >= limit) x = u32();
      return lo + (x % span);
    },
    // fork(l) is createRng('<seed>\0<l>'); fork paths stay distinct as long as labels contain no NUL.
    fork: (label) => createRng(`${seed}\u0000${label}`),
  };
}
