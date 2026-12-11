import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

/**
 * Byte-compares `actual` with `__golden__/<name>` next to the calling test file.
 * Goldens are only (re)written when STC_UPDATE_GOLDEN=1, never implicitly.
 * Usage: expectGolden(import.meta.url, 'customer.physical.json', text)
 */
export function expectGolden(testFileUrl: string, name: string, actual: string): void {
  const file = join(dirname(fileURLToPath(testFileUrl)), '__golden__', name);
  if (process.env.STC_UPDATE_GOLDEN === '1') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, actual, 'utf8');
    return;
  }
  if (!existsSync(file)) {
    throw new Error(`Missing golden file ${file}. Run with STC_UPDATE_GOLDEN=1 to create it, then review the diff.`);
  }
  const expected = readFileSync(file);
  if (!expected.equals(Buffer.from(actual, 'utf8'))) {
    // Byte mismatch: let vitest render a readable diff.
    expect(actual, `golden ${name}`).toBe(expected.toString('utf8'));
    throw new Error(`Golden ${name} differs in bytes only (encoding or BOM).`);
  }
}
