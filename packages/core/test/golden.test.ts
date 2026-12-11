import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';

describe.skipIf(process.env.STC_UPDATE_GOLDEN === '1')('expectGolden', () => {
  it('passes on a byte-identical golden', () => {
    expectGolden(import.meta.url, 'helper.txt', 'golden helper sample\n');
  });

  it('fails on a mismatch, including line endings', () => {
    expect(() => expectGolden(import.meta.url, 'helper.txt', 'golden helper sample\r\n')).toThrow();
  });

  it('fails when the golden is missing instead of creating it', () => {
    expect(() => expectGolden(import.meta.url, 'no-such-golden.txt', 'x')).toThrow(/STC_UPDATE_GOLDEN=1/);
  });
});
