// #298: imported tables follow clean names, in bulk. A fictional legacy DDL, end to end.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { APPLY_EXAMPLES } from '../src/apply-help.js';
import { createNodeHost, runCli } from '../src/index.js';

// Both foreign keys of LN_MST use its BRNCH_CD column.
const DDL = `
CREATE TABLE old.lnd.BRNCH_MST (BRNCH_CD STRING NOT NULL, BRNCH_NM STRING, CONSTRAINT PK_BRNCH PRIMARY KEY (BRNCH_CD));
CREATE TABLE old.lnd.BRW_MST (
  BRNCH_CD STRING NOT NULL, BRW_NO BIGINT NOT NULL, FULL_NM STRING,
  CONSTRAINT PK_BRW PRIMARY KEY (BRNCH_CD, BRW_NO),
  CONSTRAINT FK_BRW_BRNCH FOREIGN KEY (BRNCH_CD) REFERENCES old.lnd.BRNCH_MST (BRNCH_CD)
);
CREATE TABLE old.lnd.LN_MST (
  LN_NO STRING NOT NULL, BRNCH_CD STRING NOT NULL, BRW_NO BIGINT NOT NULL, ORIG_AMT DECIMAL(18,2), STRT_DT DATE,
  CONSTRAINT PK_LN PRIMARY KEY (LN_NO),
  CONSTRAINT FK_LN_BRW FOREIGN KEY (BRNCH_CD, BRW_NO) REFERENCES old.lnd.BRW_MST (BRNCH_CD, BRW_NO),
  CONSTRAINT FK_LN_BRNCH FOREIGN KEY (BRNCH_CD) REFERENCES old.lnd.BRNCH_MST (BRNCH_CD)
) PARTITIONED BY (STRT_DT);
CREATE TABLE old.lnd.PMT (PMT_ID BIGINT NOT NULL, LN_REF STRING, PMT_DT DATE, CONSTRAINT PK_PMT PRIMARY KEY (PMT_ID),
  CONSTRAINT FK_PMT_LN FOREIGN KEY (LN_REF) REFERENCES old.lnd.LN_MST (LN_NO)) CLUSTER BY (PMT_DT);
`;
const NAMES = `old,new
LN_MST.STRT_DT,Start date
LN_MST.ORIG_AMT,Original amount
LN_MST.LN_NO,Loan number
LN_MST,Loan
BRNCH_MST,Branch
BRNCH_MST.BRNCH_CD,Branch code
BRNCH_MST.BRNCH_NM,Branch name
BRW_MST,Borrower
BRW_MST.BRW_NO,Borrower number
BRW_MST.FULL_NM,Full name
PMT,Payment
PMT.PMT_ID,Payment ID
PMT.PMT_DT,Payment date
`;
const M = 'm.model.json';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stc-bulk-'));
  writeFileSync(join(dir, 'legacy.sql'), DDL);
  writeFileSync(join(dir, 'names.csv'), NAMES);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const stc = (...argv: string[]) => runCli(argv, createNodeHost(dir));
const json = async (...argv: string[]) => JSON.parse((await stc(...argv, '--json')).stdout);
const read = (p: string): string => readFileSync(join(dir, p), 'utf8');
const importOld = (...more: string[]) => json('import', 'ddl', 'legacy.sql', '--out', M, ...more);
const tables = (): Record<string, string[]> => Object.fromEntries(JSON.parse(read(M)).physical.map((t: { name: string; columns: { name: string }[] }) => [t.name, t.columns.map((c) => c.name).sort()]));

const CLEAN = {
  branch: ['branch_code', 'branch_name'],
  borrower: ['borrower_number', 'branch_code', 'full_name'],
  loan: ['borrower_number', 'branch_code', 'loan_number', 'original_amount', 'start_date'],
  payment: ['loan_number', 'payment_date', 'payment_id'],
};

describe('imported tables follow clean names', () => {
  it.each([
    ['old names dropped at import', [['import', 'ddl', 'legacy.sql', '--out', M, '--unpin'], ['rename', M, '--map', 'names.csv']]],
    ['in the rename', [['import', 'ddl', 'legacy.sql', '--out', M], ['rename', M, '--map', 'names.csv', '--physical']]],
    ['with stc unpin afterwards', [['import', 'ddl', 'legacy.sql', '--out', M], ['rename', M, '--map', 'names.csv'], ['unpin', M]]],
  ])('%s: clean tables, columns and foreign keys, partitioning kept, valid', async (_, steps) => {
    for (const argv of steps) expect(await stc(...argv)).toMatchObject({ exitCode: 0, stderr: '' });
    expect(tables()).toEqual(CLEAN);
    expect((await json('validate', M, '--strict')).diagnostics).toEqual([]);
    expect((await stc('compile', 'ddl-databricks', M, '--out', 'build')).exitCode).toBe(0);
    expectGolden(import.meta.url, 'bulk-names-deploy.sql', read('build/deploy.sql'));
  });

  it('import keeps the old names unless asked, and says how to change that', async () => {
    const r = await stc('import', 'ddl', 'legacy.sql', '--out', M);
    expect(r.stdout).toContain(`17 table and column names kept as in the source. To let them follow the names in the model, run stc unpin "${M}", or import with --unpin.`);
    expect(Object.keys(tables()).sort()).toEqual(['BRNCH_MST', 'BRW_MST', 'LN_MST', 'PMT']);
  });

  it('import --into --unpin leaves names already pinned in the model alone', async () => {
    await importOld();
    writeFileSync(join(dir, 'more.sql'), 'CREATE TABLE old.lnd.RGN (RGN_CD STRING NOT NULL, CONSTRAINT PK_RGN PRIMARY KEY (RGN_CD));');
    const r = await json('import', 'ddl', 'more.sql', '--into', M, '--unpin');
    expect(r.data.renamed.map((x: { from: string; to: string }) => [x.from, x.to])).toEqual([['RGN', 'rgn'], ['RGN_CD', 'rgn_cd']]);
    expect(Object.keys(tables()).sort()).toEqual(['BRNCH_MST', 'BRW_MST', 'LN_MST', 'PMT', 'rgn']);
  });
});

describe('stc unpin', () => {
  it('takes named elements; an object covers its columns; --dry-run writes nothing', async () => {
    await importOld();
    const before = read(M);
    expectGolden(import.meta.url, 'unpin-dry-run.txt', (await stc('unpin', M, 'PMT', 'LN_MST.STRT_DT', '--dry-run')).stdout);
    expect(read(M)).toBe(before);
    expectGolden(import.meta.url, 'unpin.json', (await stc('unpin', M, 'PMT', '--json')).stdout);
    expect(tables().pmt).toEqual(['LN_NO', 'pmt_dt', 'pmt_id']);
    expect(tables().LN_MST).toContain('STRT_DT');
  });

  it('keeps and reports a name that would clash; a second run has nothing to do', async () => {
    await importOld();
    await stc('rename', M, 'LN_MST.ORIG_AMT', 'Strt dt');
    const r = await json('unpin', M);
    expect(r).toMatchObject({ exitCode: 0, data: { kept: [{ kind: 'column' }] } });
    const after = read(M);
    const again = await stc('unpin', M);
    expect(again.stdout).toMatch(/^1 old name kept:\n {2}(ORIG_AMT|STRT_DT): /);
    expect(read(M)).toBe(after);
  });

  it('refuses an unknown or ambiguous name, a registry file, and says when nothing is pinned', async () => {
    await importOld('--unpin');
    expect(await json('unpin', M, 'Nope')).toMatchObject({ exitCode: 2 });
    expect(await json('unpin', M, 'BRNCH_CD')).toMatchObject({ exitCode: 2 });
    expect(await json('unpin', 'registry.json')).toMatchObject({ exitCode: 2 });
    expect((await stc('unpin', M)).stdout).toBe('No table or column name is pinned here; they all follow the names in the model.\n');
  });
});

describe('stc rename --map', () => {
  it('prints what it renames, and as JSON', async () => {
    await importOld();
    expectGolden(import.meta.url, 'rename-map.txt', (await stc('rename', M, '--map', 'names.csv', '--physical', '--dry-run')).stdout);
    writeFileSync(join(dir, 'names.csv'), 'PMT,Payment\nPMT.PMT_DT,Paid on\n');
    expectGolden(import.meta.url, 'rename-map.json', (await stc('rename', M, '--map', 'names.csv', '--json')).stdout);
  });

  it('lists every bad line and leaves the file as it was', async () => {
    await importOld();
    const before = read(M);
    writeFileSync(join(dir, 'names.csv'), 'old,new\nPMT,Payment\nPMT.LN_REF,Loan ref\nBRNCH_CD,Branch code\nNOPE,x\n');
    const r = await stc('rename', M, '--map', 'names.csv');
    expect(r.exitCode).toBe(2);
    expectGolden(import.meta.url, 'rename-map-errors.txt', r.stderr);
    writeFileSync(join(dir, 'names.csv'), 'PMT\n');
    expect(await json('rename', M, '--map', 'names.csv')).toMatchObject({ exitCode: 2, diagnostics: [{ code: 'CLI_USAGE', file: 'names.csv', message: expect.stringContaining('line 1: ') }] });
    expect(await json('rename', M, '--map', 'none.csv')).toMatchObject({ exitCode: 3 });
    expect(read(M)).toBe(before);
  });

  it('refuses names that clash, all or nothing, and says which line', async () => {
    await importOld('--unpin');
    const before = read(M);
    writeFileSync(join(dir, 'names.csv'), 'LN_MST,Loan\nLN_MST.ORIG_AMT,Amount\nLN_MST.STRT_DT,amount\n');
    const r = await json('rename', M, '--map', 'names.csv');
    expect(r.exitCode).toBe(1);
    expect(r.diagnostics).toMatchObject([{ code: 'NAMING_VIOLATION', message: expect.stringMatching(/"amount" is used twice\. \(lines 2 and 3 of names\.csv\)$/) }]);
    expect(read(M)).toBe(before);
  });

  it('takes one name or a map, not both and not neither', async () => {
    await importOld();
    for (const argv of [[], ['PMT'], ['PMT', 'Payment', '--map', 'names.csv'], ['--map', 'names.csv', '--keep-physical']])
      expect(await json('rename', M, ...argv)).toMatchObject({ exitCode: 2, diagnostics: [{ code: 'CLI_USAGE' }] });
  });
});

it('many warnings of one code print as one, and --json lists them all', async () => {
  await importOld();
  const r = await stc('validate', M);
  expectGolden(import.meta.url, 'validate-many-warnings.txt', r.stdout);
  expect((await json('validate', M)).diagnostics.filter((d: { code: string }) => d.code === 'NAMING_STYLE').length).toBeGreaterThan(10);
});

it('stc apply --help lists every op, and its examples apply', async () => {
  const { stdout } = await stc('apply', '--help');
  expectGolden(import.meta.url, 'apply-help.txt', stdout);
  await stc('init', 'Shop');
  writeFileSync(join(dir, 'base.json'), JSON.stringify([
    { op: 'addObject', name: 'Customer', layers: ['logical'], attributes: [{ name: 'Customer ID', logicalType: 'string', fields: { keyRole: 'primary' } }, { name: 'Full name', logicalType: 'string' }] },
    { op: 'addObject', name: 'Loan', layers: ['logical'], attributes: [{ name: 'Loan ID', logicalType: 'string', fields: { keyRole: 'primary' } }, { name: 'Status', logicalType: 'string' }] },
  ]));
  expect((await stc('apply', 'shop.model.json', 'base.json')).stderr).toBe('');
  for (const { ops } of APPLY_EXAMPLES) {
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
    expect(await stc('apply', 'shop.model.json', 'ops.json')).toMatchObject({ exitCode: 0, stderr: '' });
  }
  expect((await stc('validate', 'shop.model.json', '--strict')).exitCode).toBe(0);
});
