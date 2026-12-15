// #59 / D58: relationship and registry-link optionality end to end, against a copy of examples/retail-lending.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeHost, runCli } from '../src/index.js';

const EXAMPLES = new URL('../../../examples/retail-lending/models/', import.meta.url);
const PRODUCT = 'product/product.model.json';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stc-optionality-'));
  cpSync(EXAMPLES, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stc = (...argv: string[]) => runCli(argv, createNodeHost(dir));
const json = async (...argv: string[]) => JSON.parse((await stc(...argv, '--json')).stdout);
const read = (p: string): string => readFileSync(join(dir, p), 'utf8');
const ops = (batch: unknown[]): string => {
  writeFileSync(join(dir, 'ops.json'), JSON.stringify(batch));
  return 'ops.json';
};
/** `nullable` of the FK columns on tbl_loan that realize `source`. */
const fkNullable = (source: string): boolean[] => {
  const loan = (JSON.parse(read(PRODUCT)).physical as { id: string; columns: { id: string; nullable: boolean }[]; foreignKeys?: { realizes: string; columns: string[] }[] }[]).find((t) => t.id === 'tbl_loan')!;
  const cols = loan.foreignKeys!.find((f) => f.realizes === source)!.columns;
  return loan.columns.filter((c) => cols.includes(c.id)).map((c) => c.nullable);
};

describe('relationship optionality (D58)', () => {
  it('updateRelationship sets and unsets both fields; unsetting restores the bytes; toOptional drives FK nullability', async () => {
    const original = read(PRODUCT);
    await stc('physicalize', PRODUCT);
    expect(read(PRODUCT)).toBe(original); // examples' physical output is unchanged
    expect(fkNullable('rel_account_loans')).toEqual([true]);

    cpSync(join(dir, PRODUCT), join(dir, 'v1.model.json'));
    const set = { op: 'updateRelationship', id: 'rel_account_loans', set: { fromOptional: true, toOptional: false } };
    expect((await stc('apply', PRODUCT, ops([set]))).exitCode).toBe(0);
    expect(JSON.parse(read(PRODUCT)).relationships[0]).toEqual(expect.objectContaining({ fromOptional: true, toOptional: false }));

    const changes = (await json('diff', 'v1.model.json', PRODUCT)).data.changes;
    expect(changes).toContainEqual({
      kind: 'changed',
      section: 'relationships',
      entity: 'relationship',
      id: 'rel_account_loans',
      fields: [{ path: '/fromOptional', after: true }, { path: '/toOptional', after: false }],
    });

    expect((await stc('physicalize', PRODUCT)).exitCode).toBe(0);
    expect(fkNullable('rel_account_loans')).toEqual([false]);
    await stc('apply', PRODUCT, ops([{ op: 'updateRelationship', id: 'rel_account_loans', set: { toOptional: true } }]));
    await stc('physicalize', PRODUCT);
    expect(fkNullable('rel_account_loans')).toEqual([true]);

    await stc('apply', PRODUCT, ops([{ op: 'updateRelationship', id: 'rel_account_loans', unset: ['fromOptional', 'toOptional'] }]));
    await stc('physicalize', PRODUCT);
    expect(read(PRODUCT)).toBe(original);
  });
});

describe('registry link optionality (D58)', () => {
  const link = (toOptional?: boolean) => ({
    op: 'addLink',
    id: 'lnk_borrows',
    from: 'customer:obj_customer',
    to: 'product:obj_loan',
    relationship: 'borrows',
    cardinality: '1:N',
    ...(toOptional === undefined ? {} : { toOptional }),
    physicalization: { owner: 'product', pattern: 'fk' },
  });

  it('toOptional: false on an fk link gives NOT NULL FK columns; true or absent leaves them nullable; diff reports the change', async () => {
    const nullable = async (toOptional?: boolean): Promise<boolean[]> => {
      const remove = read('registry.json').includes('lnk_borrows') ? [{ op: 'removeLink', id: 'lnk_borrows' }] : [];
      expect((await stc('apply', 'registry.json', ops([...remove, link(toOptional)]))).exitCode).toBe(0);
      expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
      return fkNullable('lnk_borrows');
    };
    expect(await nullable()).toEqual([true]);
    cpSync(join(dir, 'registry.json'), join(dir, 'v1.registry.json'));
    expect(await nullable(false)).toEqual([false]);
    expect((await json('diff', 'v1.registry.json', 'registry.json')).data.changes).toEqual([
      { kind: 'changed', section: 'links', entity: 'link', id: 'lnk_borrows', fields: [{ path: '/toOptional', after: false }] },
    ]);
    expect(await nullable(true)).toEqual([true]);
  });
});
