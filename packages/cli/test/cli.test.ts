import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CODES, type ErrorCode } from '@stc/core';
import { createTargetRegistry, type CompileTarget } from '@stc/generators';
import { schemas } from '@stc/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { commands, createNodeHost, execute, gitShowError, HostError, runCli, type Host } from '../src/index.js';

const { apply } = commands;

const LENDING = new URL('./fixtures/lending/', import.meta.url);
const CUSTOMER = 'customer/customer.model.json';
const PRODUCT = 'product/product.model.json';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stc-cli-'));
  cpSync(LENDING, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stc = (...argv: string[]) => runCli(argv, createNodeHost(dir));
const read = (p: string): string => readFileSync(join(dir, p), 'utf8');
const json = async (...argv: string[]) => {
  const r = await stc(...argv, '--json');
  return { ...r, result: JSON.parse(r.stdout) };
};

describe('stc init', () => {
  it('creates a valid canonical model and refuses to overwrite it', async () => {
    const r = await json('init', 'Loan Book', '--dir', 'loans');
    expect(r.exitCode).toBe(0);
    expect(r.result.writes).toEqual(['loans/loan_book.model.json', 'loans/.gitattributes']);
    expect((await stc('validate', 'loans/loan_book.model.json', '--strict')).exitCode).toBe(0);
    const before = read('loans/loan_book.model.json');
    expect((await stc('init', 'Loan Book', '--dir', 'loans')).exitCode).toBe(2);
    expect(read('loans/loan_book.model.json')).toBe(before);
  });
});

describe('stc apply', () => {
  const ops = (bad: boolean) =>
    Array.from({ length: 10 }, (_, i) =>
      i === 6 && bad
        ? { op: 'addAttribute', objectId: 'obj_missing', name: 'Oops', logicalType: 'string' }
        : { op: 'addAttribute', objectId: 'obj_customer', name: `Field ${i}`, logicalType: 'string' },
    );

  it('one bad op in ten: exits 1 with its index and leaves the file byte-identical', async () => {
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops(true)));
    const before = read(CUSTOMER);
    const r = await stc('apply', CUSTOMER, 'ops.json', '--json');
    expect(r.exitCode).toBe(1);
    expect(read(CUSTOMER)).toBe(before);
    const result = JSON.parse(r.stdout);
    expect(result.diagnostics.map((d: { code: string; opIndex: number }) => [d.code, d.opIndex])).toEqual([['OP_TARGET_NOT_FOUND', 6]]);
    expectGolden(import.meta.url, 'apply-bad-op.json', r.stdout);
    expect((await stc('apply', CUSTOMER, 'ops.json')).stderr).toMatch(/\(op 6\)/);
  });

  it('writes all ten ops atomically; --dry-run writes nothing', async () => {
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops(false)));
    const before = read(CUSTOMER);
    const dry = await json('apply', CUSTOMER, 'ops.json', '--dry-run');
    expect(dry.exitCode).toBe(0);
    expect(dry.result.data).toMatchObject({ changed: true, dryRun: true });
    expect(dry.result.writes).toEqual([]);
    expect(read(CUSTOMER)).toBe(before);

    const r = await json('apply', CUSTOMER, 'ops.json');
    expect(r.exitCode).toBe(0);
    expect(r.result.writes).toEqual([CUSTOMER]);
    expect(r.result.data.inverse).toHaveLength(10);
    expect(read(CUSTOMER)).toContain('att_field_9');
    expect(readdirSync(join(dir, 'customer'))).toEqual(['customer.model.json']); // no temp file left
  });

  it('re-physicalizes in the same write by default, owned links via the registry; --dry-run reports it; --no-physicalize opts out (D73)', async () => {
    writeFileSync(join(dir, 'ops.json'), JSON.stringify([{ op: 'addAttribute', objectId: 'obj_customer', name: 'Phone', logicalType: 'string' }]));
    const before = read(CUSTOMER);
    const dry = await stc('apply', CUSTOMER, 'ops.json', '--dry-run', '--json');
    expectGolden(import.meta.url, 'apply-physicalized.json', dry.stdout);
    expect(JSON.parse(dry.stdout).data.physicalChanges).toEqual([expect.objectContaining({ kind: 'added', id: 'col_customer__phone' })]);
    const off = await json('apply', CUSTOMER, 'ops.json', '--no-physicalize', '--dry-run');
    expect(off.result.data).toMatchObject({ changed: true, physicalized: false });
    expect(off.result.data.physicalChanges).toBeUndefined();
    expect(read(CUSTOMER)).toBe(before);

    const r = await json('apply', CUSTOMER, 'ops.json');
    expect(r.result).toMatchObject({ exitCode: 0, diagnostics: [], writes: [CUSTOMER], data: { physicalized: true } });
    // customer owns the lnk_holds bridge: without the registry, physicalize would refuse (REF_CROSS_UNCHECKED).
    expect((await stc('validate', CUSTOMER, '--registry', '--strict')).exitCode).toBe(0);
  });

  it('a physicalize refusal still writes the logical edit, keeps the old physical section, and warns with exit 0 (D73)', async () => {
    const fk = [
      { op: 'addObject', name: 'Loan', layers: ['logical'] },
      { op: 'addRelationship', name: 'funds', from: 'obj_account', to: 'obj_loan', cardinality: '1:N' },
      { op: 'addAttribute', objectId: 'obj_loan', name: 'Acct no', logicalType: 'date' },
      { op: 'updateAttribute', id: 'att_acct_no', set: { fkOf: { relationship: 'rel_funds' } } },
    ];
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(fk));
    const physical = JSON.parse(read(PRODUCT)).physical;
    const r = await json('apply', PRODUCT, 'ops.json');
    expect(r.result).toMatchObject({
      ok: true,
      exitCode: 0,
      writes: [PRODUCT],
      data: { physicalized: false },
      diagnostics: [{ code: 'FK_ATTRIBUTE_INVALID', severity: 'warning', file: PRODUCT }],
    });
    expect(JSON.parse(read(PRODUCT)).physical).toEqual(physical);
    expect(read(PRODUCT)).toContain('att_acct_no');
  });

  it('a malformed op batch is a validation failure (exit 1), a missing one an I/O error (exit 3)', async () => {
    writeFileSync(join(dir, 'ops.json'), '[{"op": "addObject"}]');
    expect((await stc('apply', CUSTOMER, 'ops.json')).exitCode).toBe(1);
    writeFileSync(join(dir, 'ops.json'), '[');
    expect((await stc('apply', CUSTOMER, 'ops.json')).exitCode).toBe(1);
    expect((await stc('apply', CUSTOMER, 'none.json')).exitCode).toBe(3);
  });

  it('reads the op batch from stdin with -; parse errors name <stdin>; a bad op is exit 1 with opIndex', async () => {
    const withStdin = (text: string): Host => ({ ...createNodeHost(dir), readStdin: async () => text });
    const before = read(CUSTOMER);
    const parseErr = JSON.parse((await runCli(['apply', CUSTOMER, '-', '--json'], withStdin('['))).stdout);
    expect(parseErr).toMatchObject({ exitCode: 1, diagnostics: [{ file: '<stdin>' }] });
    const bad = JSON.parse((await runCli(['apply', CUSTOMER, '-', '--json'], withStdin(JSON.stringify(ops(true))))).stdout);
    expect(bad.diagnostics.map((d: { code: string; opIndex: number }) => [d.code, d.opIndex])).toEqual([['OP_TARGET_NOT_FOUND', 6]]);
    expect(read(CUSTOMER)).toBe(before);
    const r = await runCli(['apply', CUSTOMER, '-', '--json'], withStdin(JSON.stringify(ops(false))));
    expect(r.exitCode).toBe(0);
    expect(read(CUSTOMER)).toContain('att_field_9');
  });

  it('takes an inline op batch; - without a stdin (stc mcp) is a usage error', async () => {
    const ctx = { host: createNodeHost(dir), targets: createTargetRegistry([]) };
    const before = read(CUSTOMER);
    const bad = await execute(apply, { file: CUSTOMER, ops: ops(true) }, ctx);
    expect(bad).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'OP_TARGET_NOT_FOUND', opIndex: 6 }] });
    expect(read(CUSTOMER)).toBe(before);
    const noStdin = await execute(apply, { file: CUSTOMER, ops: '-' }, { ...ctx, host: { ...ctx.host, readStdin: undefined } });
    expect(noStdin).toMatchObject({ exitCode: 2, diagnostics: [{ code: 'CLI_USAGE' }] });
    expect((await execute(apply, { file: CUSTOMER, ops: ops(false) }, ctx)).exitCode).toBe(0);
    expect(read(CUSTOMER)).toContain('att_field_9');
  });

  it('checks cross-model refs through the registry found by walking up', async () => {
    const op = [{ op: 'addAttribute', objectId: 'obj_customer', name: 'Ccy', logicalType: 'string', fields: { vvlRef: 'reference:vvl_nope' } }];
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(op));
    const r = await json('apply', CUSTOMER, 'ops.json');
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics.map((d: { code: string }) => d.code)).toContain('REF_CROSS_UNRESOLVED');
  });
});

describe('stc validate', () => {
  it('--registry fails on a missing cross-model ref; without it the ref is only a warning', async () => {
    writeFileSync(join(dir, CUSTOMER), read(CUSTOMER).replace('product:obj_account', 'product:obj_gone'));
    const plain = await json('validate', CUSTOMER);
    expect(plain.exitCode).toBe(0);
    expect(new Set(plain.result.diagnostics.map((d: { code: string }) => d.code))).toEqual(new Set(['REF_CROSS_UNCHECKED']));

    const r = await stc('validate', '--registry', '--json');
    expect(r.exitCode).toBe(1);
    expectGolden(import.meta.url, 'validate-registry-missing-ref.json', r.stdout);
    expect((await stc('validate', CUSTOMER, '--registry', 'registry.json')).exitCode).toBe(1);
  });

  it('--strict turns FMT_NOT_CANONICAL into an error', async () => {
    writeFileSync(join(dir, 'product/product.model.json'), JSON.stringify(JSON.parse(read('product/product.model.json'))));
    const lax = await json('validate', 'product/product.model.json');
    expect(lax.exitCode).toBe(0);
    expect(lax.result.diagnostics).toMatchObject([{ code: 'FMT_NOT_CANONICAL', severity: 'warning' }]);
    const strict = await json('validate', 'product/product.model.json', '--strict');
    expect(strict.exitCode).toBe(1);
    expect(strict.result.diagnostics).toMatchObject([{ code: 'FMT_NOT_CANONICAL', severity: 'error' }]);
  });

  it('validates an ontology stub file', async () => {
    writeFileSync(join(dir, 'x.ontology.json'), '{\n  "formatVersion": "1.0"\n}\n');
    expect((await stc('validate', 'x.ontology.json')).exitCode).toBe(0);
  });
});

describe('stc show', () => {
  it('prints the model or one object', async () => {
    const r = await json('show', CUSTOMER, '--object', 'obj_customer');
    expect(r.result.data.object.id).toBe('obj_customer');
    expect((await stc('show', CUSTOMER)).stdout).toContain('att_preferred_currency  Preferred currency: string');
    expect((await stc('show', CUSTOMER, '--object', 'obj_nope')).exitCode).toBe(2);
  });

  it('--logical leaves out physical and diagrams; with --object it changes nothing', async () => {
    const full = (await json('show', CUSTOMER)).result.data.model;
    const r = await json('show', CUSTOMER, '--logical');
    expect(r.exitCode).toBe(0);
    expect(Object.keys(r.result.data.model)).toEqual(Object.keys(full).filter((k) => k !== 'physical' && k !== 'diagrams'));
    expect((await stc('show', CUSTOMER, '--logical', '--object', 'obj_customer', '--json')).stdout).toBe(
      (await stc('show', CUSTOMER, '--object', 'obj_customer', '--json')).stdout,
    );
  });

  it('the outline marks keys, required, value lists, kinds, history; lists imports and VVLs', async () => {
    const doc = JSON.parse(read(CUSTOMER));
    doc.vvls = [{ id: 'vvl_tier', name: 'Tier', values: [{ code: 'GOLD' }, { code: 'SILVER' }] }];
    doc.objects[0].physicalization = { pattern: '1:1', history: 'scd2' };
    doc.objects.push({
      id: 'obj_vip',
      name: 'Vip',
      layers: ['logical'],
      supertype: 'obj_customer',
      attributes: [{ id: 'att_tier', name: 'Tier', logicalType: 'string', nullable: false, keyRole: 'alternate', vvlRef: 'vvl_tier' }],
    });
    writeFileSync(join(dir, CUSTOMER), JSON.stringify(doc));
    const r = await stc('show', CUSTOMER, '--logical');
    expect(r.exitCode).toBe(0);
    expectGolden(import.meta.url, 'show-outline.txt', r.stdout);
  });
});

describe('stc add', () => {
  it('builds one op per call and returns the assigned id', async () => {
    const f = 'product/product.model.json';
    expect((await json('add', 'entity', f, 'Loan')).result.data.id).toBe('obj_loan');
    const att = await json('add', 'attribute', f, 'Principal', '--object', 'obj_loan', '--logical-type', 'decimal', '--precision', '18', '--scale', '2');
    expect(att.result.data.id).toBe('att_principal');
    expect((await json('add', 'vvl', f, 'Loan status', '--values', 'OPEN,CLOSED')).result.data.id).toBe('vvl_loan_status');
    const rel = await json('add', 'rel', f, 'funds', '--from', 'obj_account', '--to', 'obj_loan', '--cardinality', '1:N');
    expect(rel.result.data.id).toBe('rel_funds');
    expect(rel.result.data.physicalized).toBe(true);
    // Each add re-physicalizes in the same write (D73), so the model is clean without `stc physicalize`.
    expect((await stc('validate', f, '--strict')).exitCode).toBe(0);
  });

  it('a failing add leaves the file untouched; a missing option is a usage error', async () => {
    const f = 'product/product.model.json';
    const before = read(f);
    expect((await stc('add', 'rel', f, 'x', '--from', 'obj_nope', '--to', 'obj_account', '--cardinality', '1:N')).exitCode).toBe(1);
    expect((await stc('add', 'attribute', f, 'x', '--logical-type', 'string')).exitCode).toBe(2);
    expect((await stc('add', 'attribute', f, 'x', '--object', 'obj_account', '--logical-type', 'varchar')).exitCode).toBe(2);
    expect(read(f)).toBe(before);
  });
});

describe('stc rename and stc set', () => {
  /** product, with a legacy table and column name pinned, a second attribute called Status, and a value list. */
  const legacy = async () => {
    const ops = [
      { op: 'addAttribute', objectId: 'obj_account', name: 'Status', logicalType: 'string' },
      { op: 'addObject', name: 'Loan', layers: ['logical'], attributes: [{ name: 'Loan id', logicalType: 'bigint', fields: { keyRole: 'primary' } }, { name: 'Status', logicalType: 'string' }, { name: 'Balance', logicalType: 'decimal', fields: { precision: 18, scale: 2 } }] },
      { op: 'addRelationship', name: 'Funds', from: 'obj_account', to: 'obj_loan', cardinality: '1:N' },
      { op: 'addVvl', name: 'Loan status', values: [{ code: 'OPEN' }] },
      { op: 'setPhysicalization', target: 'obj_account', physicalization: { pattern: '1:1', params: { tableName: 'acct_mst', columns: [{ attr: 'att_status', physicalName: 'stat_cd' }] } } },
      { op: 'setPhysicalization', target: 'rel_funds', physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_account_id', name: 'acct_no' }] } } },
    ];
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
    expect((await stc('apply', PRODUCT, 'ops.json')).stderr).toBe('');
  };
  const doc = () => JSON.parse(read(PRODUCT));
  const table = (id: string) => doc().physical.find((t: { id: string }) => t.id === id);

  it('rename: by name, by Object.Attribute and by ID, for every kind of element', async () => {
    await legacy();
    for (const [target, name, id] of [
      ['Loan', 'Facility', 'obj_loan'],
      ['Facility.Status', 'Facility state', 'att_status_2'],
      ['rel_funds', 'Finances', 'rel_funds'],
      ['Loan status', 'Facility status', 'vvl_loan_status'],
    ] as const) {
      const r = await json('rename', PRODUCT, target, name);
      expect(r.result).toMatchObject({ exitCode: 0, writes: [PRODUCT], data: { id, applied: [{ id, set: { name } }], pinned: [] } });
    }
    expect(table('tbl_loan')).toMatchObject({ name: 'facility' }); // no pin: the table follows by default
    expect((await stc('validate', PRODUCT, '--strict')).exitCode).toBe(0);
  });

  it('rename: a pinned table or column keeps its name and says so; --physical renames it too', async () => {
    await legacy();
    const before = read(PRODUCT);
    const dry = await stc('rename', PRODUCT, 'Account', 'Deposit account', '--dry-run');
    expect(dry).toMatchObject({ exitCode: 0, stdout: 'Dry run: Renamed Account to Deposit account.\nThe table keeps its pinned name acct_mst. Add --physical to rename the table too.\nTo let every pinned name follow, run stc unpin "product/product.model.json".\n' });
    expect(read(PRODUCT)).toBe(before);

    const kept = await stc('rename', PRODUCT, 'Account', 'Deposit account', '--json');
    expectGolden(import.meta.url, 'rename-pinned.json', kept.stdout);
    expect(table('tbl_account').name).toBe('acct_mst');
    const again = await stc('rename', PRODUCT, 'obj_account', 'Deposit account', '--physical');
    expect(again.stdout).toContain('The table is renamed too: acct_mst → deposit_account.');
    expect(table('tbl_account').name).toBe('deposit_account');
    expect(table('tbl_account').columns.map((c: { name: string }) => c.name)).toContain('stat_cd'); // only the element's own pin

    await stc('rename', PRODUCT, 'Deposit account.Status', 'Account state', '--physical');
    expect(table('tbl_account').columns.map((c: { name: string }) => c.name)).toContain('account_state');
    // An FK column's name does not come from the relationship's name, so that pin stays and is not mentioned.
    expect((await stc('rename', PRODUCT, 'Funds', 'Finances', '--physical')).stdout).toBe('Renamed Funds to Finances.\n');
    expect(table('tbl_loan').columns.map((c: { name: string }) => c.name)).toContain('acct_no');
  });

  it('rename: an unpinned table, its key and the columns that point to it are reported; --keep-physical keeps them all', async () => {
    writeFileSync(join(dir, 'ops.json'), JSON.stringify([
      { op: 'addObject', name: 'Branch', layers: ['logical'], attributes: [{ name: 'Branch code', logicalType: 'string', fields: { keyRole: 'primary' } }] },
      { op: 'setPhysicalization', target: 'obj_branch', physicalization: { pattern: '1:1', history: 'scd2' } },
      { op: 'addRelationship', name: 'Opens', from: 'obj_branch', to: 'obj_account', cardinality: '1:N' },
    ]));
    expect((await stc('apply', PRODUCT, 'ops.json')).stderr).toBe('');
    const before = read(PRODUCT);
    const physical = JSON.stringify(doc().physical);
    const dry = await stc('rename', PRODUCT, 'Branch', 'Office', '--dry-run');
    expect(dry.stdout).toBe(
      'Dry run: Renamed Branch to Office.\nThe table is renamed too: branch → office.\nAlso renamed: column branch_sk → office_sk in branch, column branch_sk → office_sk in account.\nAdd --keep-physical to keep the old names.\n',
    );
    expect((await stc('rename', PRODUCT, 'Branch', 'Office', '--physical', '--keep-physical')).exitCode).toBe(2);
    expect(read(PRODUCT)).toBe(before);

    const kept = await stc('rename', PRODUCT, 'Branch', 'Office', '--keep-physical');
    expect(kept.stdout).toBe('Renamed Branch to Office.\nThese names stay as they are: branch, branch_sk in branch, branch_sk in account.\n');
    expect(JSON.stringify(doc().physical)).toBe(physical);
    writeFileSync(join(dir, PRODUCT), before);

    const r = await stc('rename', PRODUCT, 'Branch', 'Office', '--json');
    expectGolden(import.meta.url, 'rename-table.json', r.stdout);
    // What the output says to do afterwards gives the same names as keeping them at once.
    await stc('rename', PRODUCT, 'Office', 'Branch');
    await stc('rename', PRODUCT, 'Branch', 'Office', '--keep-physical');
    expect(JSON.stringify(doc().physical)).toBe(physical);
  });

  it('rename: a taken table name, an ambiguous or unknown target and a non-model file are refused, file untouched', async () => {
    await legacy();
    const before = read(PRODUCT);
    expect((await json('rename', PRODUCT, 'Account', 'Loan', '--physical')).result).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'NAMING_VIOLATION' }] });
    const many = await stc('rename', PRODUCT, 'Status', 'State');
    expect(many.exitCode).toBe(2);
    expect(many.stderr).toContain('att_status (attribute Account.Status), att_status_2 (attribute Loan.Status)');
    expect((await stc('rename', PRODUCT, 'Nope', 'State')).exitCode).toBe(2);
    expect((await stc('rename', 'registry.json', 'product', 'x')).exitCode).toBe(2);
    expect((await stc('rename', 'none.model.json', 'a', 'b')).exitCode).toBe(3);
    expect(read(PRODUCT)).toBe(before);
  });

  it('identifying (D75): add rel --identifying and set identifying=true|false, as one batch each', async () => {
    await legacy();
    const start = read(PRODUCT);
    const dry = await stc('set', PRODUCT, 'Funds', 'identifying=true', '--dry-run', '--json');
    expectGolden(import.meta.url, 'set-identifying-dry-run.json', dry.stdout);
    expect(read(PRODUCT)).toBe(start);
    expect((await stc('set', PRODUCT, 'Funds', 'identifying=true', 'description=Pays out')).stdout).toBe('Updated identifying, description on Funds.\n');
    expect(table('tbl_loan').primaryKey).toEqual(['col_loan__account_id', 'col_loan__loan_id']);
    expect((await stc('show', PRODUCT)).stdout).toContain("part of Loan's key");
    expect((await stc('set', PRODUCT, 'Funds', 'identifying=true')).stdout).toBe('Updated identifying on Funds (no change).\n');
    await stc('set', PRODUCT, 'Funds', 'identifying=false');
    expect(table('tbl_loan').primaryKey).toEqual(['col_loan__loan_id']);
    expect((await stc('show', PRODUCT)).stdout).not.toContain("part of Loan's key");

    const added = await json('add', 'rel', PRODUCT, 'Backs', '--from', 'obj_loan', '--to', 'obj_account', '--cardinality', '1:N', '--identifying');
    expect(added.result).toMatchObject({ exitCode: 0, data: { id: 'rel_backs' } });
    const before = read(PRODUCT);
    for (const [args, why] of [
      [['set', PRODUCT, 'Funds', 'identifying=true'], "identifying: Account's key comes from Loan, so Loan's key cannot come from Account."],
      [['add', 'rel', PRODUCT, 'Shares', '--from', 'obj_loan', '--to', 'obj_account', '--cardinality', 'M:N', '--identifying'], 'identifying: A table of its own links Loan and Account'],
      [['set', PRODUCT, 'Funds', 'identifying=maybe'], 'Use true or false.'],
      [['set', PRODUCT, 'Funds', 'nope=1'], 'identifying'],
      [['set', PRODUCT, 'Loan', 'identifying=true'], 'identifying is not a field stc set can change on the object Loan'],
    ] as const) {
      const r = await stc(...args);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain(why);
    }
    expect(read(PRODUCT)).toBe(before);
  });

  it('set: reads each value as its field type, clears with field=, and --dry-run writes nothing', async () => {
    await legacy();
    const before = read(PRODUCT);
    const args = ['set', PRODUCT, 'Loan.Status', 'length=10', 'nullable=false', 'default=1', 'synonyms=State, Phase', 'vvlRef=vvl_loan_status', 'description=a = b'];
    const dry = await stc(...args, '--dry-run', '--json');
    expectGolden(import.meta.url, 'set-dry-run.json', dry.stdout);
    expect(read(PRODUCT)).toBe(before);
    expect((await stc(...args)).stdout).toBe('Updated length, nullable, default, synonyms, vvlRef, description on Loan.Status.\n');
    await stc('set', PRODUCT, 'Loan.Status', 'description=', 'length=20');
    const status = doc().objects.find((o: { id: string }) => o.id === 'obj_loan').attributes.find((a: { name: string }) => a.name === 'Status');
    expect(status).toEqual({ id: 'att_status_2', name: 'Status', logicalType: 'string', length: 20, nullable: false, default: '1', synonyms: ['State', 'Phase'], vvlRef: 'vvl_loan_status' });

    const applied = async (...a: string[]) => (await json('set', PRODUCT, ...a)).result.data.applied[0].set;
    expect(await applied('Balance', 'min=-0.5', 'max=99999999999999.99')).toEqual({ min: -0.5, max: '99999999999999.99' }); // too long for a number
    expect(await applied('Funds', 'cardinality=1:1', 'toOptional=true')).toEqual({ cardinality: '1:1', toOptional: true });
    expect(await applied('Loan', 'volumeEstimate=5000', 'tags=lending')).toEqual({ volumeEstimate: 5000, tags: ['lending'] });
    expect(await applied('vvl_loan_status', 'description=Where a loan stands')).toEqual({ description: 'Where a loan stands' });
  });

  it('set: an unknown field lists the settable ones, a bad value the allowed ones; the file is untouched', async () => {
    await legacy();
    const before = read(PRODUCT);
    const bad = async (...fields: string[]) => {
      const r = await json('set', PRODUCT, 'Loan.Status', ...fields);
      expect(r.exitCode).toBe(2);
      return r.result.diagnostics.map((d: { message: string }) => d.message);
    };
    expect(await bad('colour=red', '__proto__=x')).toEqual([expect.stringMatching(/^colour is not a field .*Fields: .*nullable.*stc apply/), expect.stringMatching(/^__proto__ is not a field/)]);
    const values = await bad('keyRole=foreign', 'nullable=maybe', 'length=x', 'description=fine');
    expect(values).toHaveLength(3);
    expect(values.join('\n')).toMatch(/keyRole=foreign: .*primary, alternate/);
    expect(values.join('\n')).toMatch(/nullable=maybe: .*true or false/);
    expect(values.join('\n')).toMatch(/length=x: must be integer/);
    expect(await bad('fkOf=rel_funds')).toEqual([expect.stringContaining('stc apply')]);
    expect(await bad('name=x')).toEqual([expect.stringContaining('stc rename')]);
    expect(await bad('logicalType=')).toEqual([expect.stringContaining('cannot be cleared')]);
    expect((await stc('set', PRODUCT, 'Loan.Status', 'description')).exitCode).toBe(2);
    expect((await stc('set', PRODUCT, 'Loan.Status', 'vvlRef=vvl_nope')).exitCode).toBe(1); // well formed, but the model refuses it
    expect(read(PRODUCT)).toBe(before);
  });
});

describe('stc physicalize', () => {
  const mtime = (p: string): number => statSync(join(dir, p)).mtimeMs;

  it('is a no-op on a fresh model: exit 0, nothing written, mtime untouched', async () => {
    const before = mtime(CUSTOMER);
    const r = await json('physicalize', CUSTOMER);
    expect(r.exitCode).toBe(0);
    expect(r.result.data.models).toEqual([{ file: CUSTOMER, changed: false, changes: [] }]);
    expect(r.result.writes).toEqual([]);
    expect(mtime(CUSTOMER)).toBe(before);
    expect((await json('physicalize', '--registry', '--check')).exitCode).toBe(0);
  });

  it('--check exits 1 on a hand-edited physical column with the physical diff; physicalize repairs it', async () => {
    const edited = read(CUSTOMER).replace('"name": "preferred_currency"', '"name": "pref_ccy"');
    writeFileSync(join(dir, CUSTOMER), edited);
    const r = await stc('physicalize', CUSTOMER, '--check', '--json');
    expect(r.exitCode).toBe(1);
    expect(read(CUSTOMER)).toBe(edited);
    expectGolden(import.meta.url, 'physicalize-check-drift.json', r.stdout);
    // Human output: grouped by file, each diagnostic followed by its fix line.
    expectGolden(import.meta.url, 'validate-drift-human.txt', (await stc('validate', CUSTOMER, '--registry')).stderr);

    const fix = await json('physicalize', CUSTOMER);
    expect(fix.exitCode).toBe(0);
    expect(fix.result.writes).toEqual([CUSTOMER]);
    expect(read(CUSTOMER)).toBe(readFileSync(new URL(`./fixtures/lending/${CUSTOMER}`, import.meta.url), 'utf8'));
  });

  it("--registry --check fails for customer when product:obj_account's key changes; --registry regenerates it", async () => {
    const ops = [{ op: 'updateAttribute', id: 'att_account_id', set: { logicalType: 'string', length: 20 } }];
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
    // --no-physicalize leaves product stale too; apply's default would regenerate product, not customer (D73).
    expect((await stc('apply', PRODUCT, 'ops.json', '--no-physicalize')).exitCode).toBe(0);
    const before = read(CUSTOMER);
    const r = await json('physicalize', '--registry', '--check');
    expect(r.exitCode).toBe(1);
    expect(new Set(r.result.diagnostics.filter((d: { severity: string }) => d.severity === 'error').map((d: { file: string }) => d.file))).toEqual(
      new Set([CUSTOMER, PRODUCT]),
    );
    expect(read(CUSTOMER)).toBe(before);

    // All or nothing: one model that cannot be physicalized means no model is written.
    const product = read(PRODUCT);
    writeFileSync(join(dir, CUSTOMER), '{');
    expect((await json('physicalize', '--registry')).result).toMatchObject({ exitCode: 1, writes: [] });
    expect(read(PRODUCT)).toBe(product);
    writeFileSync(join(dir, CUSTOMER), before);

    const regen = await json('physicalize', '--registry');
    expect(regen.exitCode).toBe(0);
    expect(regen.result.writes).toEqual([CUSTOMER, PRODUCT]);
    expect((await stc('physicalize', '--registry', '--check')).exitCode).toBe(0);
    expect((await stc('validate', '--registry', '--strict')).exitCode).toBe(0);
  });

  it('refuses without a registry when the model has link tables; needs a file or --registry', async () => {
    rmSync(join(dir, 'registry.json'));
    const r = await json('physicalize', CUSTOMER);
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics).toMatchObject([{ code: 'REF_CROSS_UNCHECKED', severity: 'error' }]);
    expect((await stc('physicalize')).exitCode).toBe(2);
  });
});

describe('stc diff', () => {
  it('reports changes by ID; a rename is `changed name`', async () => {
    writeFileSync(join(dir, 'v2.model.json'), read(CUSTOMER).replace('"name": "Preferred currency"', '"name": "Home currency"'));
    const r = await stc('diff', CUSTOMER, 'v2.model.json', '--json');
    expect(r.exitCode).toBe(0);
    expectGolden(import.meta.url, 'diff-rename.json', r.stdout);
    expect(JSON.parse(r.stdout).data.changes).toEqual([
      {
        kind: 'changed',
        section: 'objects',
        entity: 'attribute',
        id: 'att_preferred_currency',
        parentId: 'obj_customer',
        fields: [{ path: '/name', before: 'Preferred currency', after: 'Home currency' }],
      },
    ]);
    expect((await stc('diff', CUSTOMER, 'v2.model.json', '--format', 'json')).stdout).toBe('changed attribute att_preferred_currency (/name)\n');
    expect((await stc('diff', CUSTOMER, CUSTOMER, '--format', 'json')).stdout).toBe('No changes.\n');
    expect((await stc('diff', CUSTOMER, 'registry.json')).exitCode).toBe(2);
    expect((await stc('diff', CUSTOMER, 'nope.model.json')).exitCode).toBe(3);
  });

  it('--format markdown|html prints the grouped report and returns it as data.text', async () => {
    writeFileSync(join(dir, 'v2.model.json'), read(CUSTOMER).replace('"name": "Preferred currency"', '"name": "Home currency"'));
    const md = await stc('diff', CUSTOMER, 'v2.model.json', '--format', 'markdown');
    expect(md.exitCode).toBe(0);
    expectGolden(import.meta.url, 'diff-rename.md', md.stdout);
    expect(md.stdout).toContain('| attribute **Home currency** (`att_preferred_currency`) | changed | `/name` | `"Preferred currency"` | `"Home currency"` |');
    const r = await json('diff', CUSTOMER, 'v2.model.json', '--format', 'markdown');
    expect(r.result.data.text).toBe(md.stdout);
    expect(r.result.data.changes).toHaveLength(1);
    const html = await stc('diff', CUSTOMER, 'v2.model.json', '--format', 'html');
    expect(html.stdout).toMatch(/^<!doctype html>[\s\S]*<ins><code>&quot;Home currency&quot;<\/code><\/ins>[\s\S]*<\/html>\n$/);
    expect((await json('diff', CUSTOMER, 'v2.model.json')).result.data.text).toBeUndefined();
    expect((await stc('diff', CUSTOMER, 'v2.model.json', '--format', 'pdf')).exitCode).toBe(2);
  });

  it('human output defaults to the grouped report; --json keeps the change list only', async () => {
    writeFileSync(join(dir, 'v2.model.json'), read(CUSTOMER).replace('"name": "Preferred currency"', '"name": "Home currency"'));
    expect((await stc('diff', CUSTOMER, 'v2.model.json')).stdout).toBe((await stc('diff', CUSTOMER, 'v2.model.json', '--format', 'markdown')).stdout);
    expect((await json('diff', CUSTOMER, 'v2.model.json')).result.data).toEqual({ changes: [expect.objectContaining({ id: 'att_preferred_currency' })] });
  });

  describe('one file against Git', () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=STC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });
    const ceiling = process.env.GIT_CEILING_DIRECTORIES;
    // So the temp directory never finds a repository above it.
    beforeEach(() => void (process.env.GIT_CEILING_DIRECTORIES = dirname(dir)));
    afterEach(() => void (ceiling === undefined ? delete process.env.GIT_CEILING_DIRECTORIES : (process.env.GIT_CEILING_DIRECTORIES = ceiling)));
    const commit = () => {
      git('init', '-q');
      git('add', '.');
      git('commit', '-qm', 'baseline');
    };
    const rename = () => writeFileSync(join(dir, CUSTOMER), read(CUSTOMER).replace('"name": "Preferred currency"', '"name": "Home currency"'));

    it('diffs the working-tree file against HEAD, or --from <ref>; two files keep working', async () => {
      commit();
      const first = git('rev-parse', 'HEAD').trim();
      rename();
      const r = await json('diff', CUSTOMER);
      expect(r.exitCode).toBe(0);
      expect(r.result.data.changes).toEqual([expect.objectContaining({ kind: 'changed', id: 'att_preferred_currency' })]);
      expect((await json('diff', CUSTOMER, '--from', 'HEAD')).result).toEqual(r.result);
      const human = await stc('diff', CUSTOMER);
      expect(human.stdout).toMatch(/^## `customer\/customer.model.json` against `HEAD` \(Customer\)\n/);
      expect(human.stdout).toContain('| `"Preferred currency"` | `"Home currency"` |');
      git('commit', '-qam', 'rename');
      expect((await json('diff', CUSTOMER)).result.data.changes).toEqual([]);
      expect((await json('diff', CUSTOMER, '--from', first)).result.data.changes).toEqual(r.result.data.changes);
      expect((await json('diff', CUSTOMER, '--from', 'HEAD~1')).result.data.changes).toEqual(r.result.data.changes);
    });

    it('two files plus --from is a usage error', async () => {
      const r = await json('diff', CUSTOMER, CUSTOMER, '--from', 'HEAD');
      expect(r.exitCode).toBe(2);
      expect(r.result.diagnostics).toEqual([expect.objectContaining({ code: 'CLI_USAGE' })]);
    });

    const io = async (...argv: string[]) => {
      const r = await json('diff', ...argv);
      expect(r.exitCode).toBe(3);
      expect(r.stdout).not.toContain(dir); // no absolute paths: the output is machine-independent
      return r.result.diagnostics[0];
    };
    const hint = 'Commit the baseline first (git add, then git commit), or compare two files with stc diff <before> <after>.';

    it('exit 3 with a clean message and a hint: not a repository, file not committed, unknown revision', async () => {
      expect(await io(CUSTOMER)).toEqual(expect.objectContaining({ code: 'CLI_IO', file: CUSTOMER, message: 'not in a Git repository', hint }));
      commit();
      writeFileSync(join(dir, 'new.model.json'), read(CUSTOMER));
      expect(await io('new.model.json')).toEqual(expect.objectContaining({ file: 'new.model.json', message: "new.model.json is not in Git revision 'HEAD'", hint }));
      expect(await io(CUSTOMER, '--from', 'no-such-ref')).toEqual(expect.objectContaining({ message: "unknown Git revision 'no-such-ref'", hint }));
      expect((await stc('diff', CUSTOMER, '--from', 'no-such-ref')).stderr).toContain(`fix: ${hint}`);
    });

    it('compile --mode alter --from <ref> gets the same clean messages (no hint)', async () => {
      commit();
      const r = await json('compile', 'ddl-databricks', CUSTOMER, '--out', 'build', '--mode', 'alter', '--from', 'no-such-ref');
      expect(r.exitCode).toBe(3);
      expect(r.result.diagnostics).toEqual([{ code: 'CLI_IO', severity: 'error', path: '', objectId: null, message: "unknown Git revision 'no-such-ref'", file: CUSTOMER }]);
    });
  });
});

describe('gitShowError', () => {
  const p = '/abs/secret/dir/m.model.json';
  const fail = (stderr: string, code: unknown = 128) => gitShowError(p, 'HEAD', Object.assign(new Error(`Command failed: git -C /abs/secret/dir show`), { code, stderr }));
  it.each([
    ['fatal: not a git repository (or any parent up to mount point /)\n', 'not in a Git repository', 'notRepo'],
    ["fatal: path 'm.model.json' exists on disk, but not in 'HEAD'\n", "m.model.json is not in Git revision 'HEAD'", 'notInRef'],
    ["fatal: path 'm.model.json' does not exist in 'HEAD'\n", "m.model.json is not in Git revision 'HEAD'", 'notInRef'],
    ["fatal: invalid object name 'HEAD'.\n", "unknown Git revision 'HEAD'", 'unknownRef'],
    ["fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.\n", "unknown Git revision 'HEAD'", 'unknownRef'],
    ['fatal: something else\n', 'git show HEAD:m.model.json failed', undefined],
  ])('%s', (stderr, message, failure) => {
    const e = fail(stderr);
    expect([e.message, e.gitFailure, e.path]).toEqual([message, failure, p]);
    expect(e.message).not.toContain('/abs');
  });
  it('git missing', () => expect(fail('', 'ENOENT').message).toBe('git is not installed or not on PATH'));
});

describe('stc merge', () => {
  // Git runs `stc merge %O %A %B --path %P` with temp files for %O %A %B.
  const sides = (ours: string, theirs: string) => {
    const base = read(CUSTOMER);
    const rename = (to: string) => base.replace('"name": "Preferred currency"', `"name": "${to}"`);
    writeFileSync(join(dir, '.merge_base'), base);
    writeFileSync(join(dir, '.merge_ours'), ours === 'Main' ? base : rename(ours));
    writeFileSync(join(dir, '.merge_theirs'), theirs === 'Overview' ? base.replace('"name": "Main"', '"name": "Overview"') : rename(theirs));
  };
  const merge = (...extra: string[]) => json('merge', '.merge_base', '.merge_ours', '.merge_theirs', '--path', CUSTOMER, ...extra);

  it('merges non-overlapping changes into %A with a regenerated physical layer; exit 0', async () => {
    sides('Home currency', 'Overview');
    const r = await merge();
    expect(r.exitCode).toBe(0);
    expect(r.result).toMatchObject({ data: { file: CUSTOMER, conflicts: 0, stale: [] }, diagnostics: [], writes: ['.merge_ours'] });
    const merged = read('.merge_ours');
    expect(merged).toContain('"name": "Home currency"');
    expect(merged).toContain('"name": "Overview"');
    expect(merged).toContain('"name": "home_currency"'); // physical column regenerated, not merged
    writeFileSync(join(dir, CUSTOMER), merged);
    expect((await stc('validate', '--registry', '--strict')).exitCode).toBe(0);
    expect(statSync(join(dir, `${CUSTOMER}.stc-conflicts.json`), { throwIfNoEntry: false })).toBeUndefined();
  });

  it('a true conflict keeps ours in %A, writes <path>.stc-conflicts.json and exits 1, with no conflict markers', async () => {
    sides('Home currency', 'Settlement currency');
    const r = await merge();
    expect(r.exitCode).toBe(1);
    expectGolden(import.meta.url, 'merge-conflict.json', r.stdout);
    const report = JSON.parse(read(`${CUSTOMER}.stc-conflicts.json`));
    expect(report.conflicts[0]).toMatchObject({ code: 'MERGE_CONFLICT', base: 'Preferred currency', ours: 'Home currency', theirs: 'Settlement currency' });
    expect(read('.merge_ours')).not.toContain('<<<<<<<');
    expect(read('.merge_ours')).toContain('"name": "home_currency"');
  });

  it('refuses a registry path (exit 2) and needs --path', async () => {
    sides('Main', 'Overview');
    expect((await json('merge', '.merge_base', '.merge_ours', '.merge_theirs', '--path', 'registry.json')).exitCode).toBe(2);
    expect((await json('merge', '.merge_base', '.merge_ours', '.merge_theirs')).exitCode).toBe(2);
  });
});

describe('stc init .gitattributes', () => {
  it('adds the merge-driver lines once, at the repo root, keeping existing lines', async () => {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.gitattributes'), '*.png binary');
    const r = await json('init', 'Loan Book', '--dir', 'loans');
    expect(r.result.writes).toEqual(['loans/loan_book.model.json', '.gitattributes']);
    expect(read('.gitattributes')).toBe('*.png binary\n*.model.json merge=stc\n*.ontology.json merge=stc\n');
    expect((await json('init', 'Deposits', '--dir', 'deposits')).result.writes).toEqual(['deposits/deposits.model.json']);
  });
});

describe('stc registry', () => {
  it('add creates registry.json when none exists; link takes owner and pattern; list prints both', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'stc-reg-'));
    try {
      const run = (...argv: string[]) => runCli([...argv, '--json'], createNodeHost(fresh));
      expect((await run('registry', 'add', 'customer', 'customer/customer.model.json')).exitCode).toBe(3); // model file missing
      cpSync(LENDING, fresh, { recursive: true });
      rmSync(join(fresh, 'registry.json'));
      for (const m of ['reference', 'customer', 'product']) {
        expect((await run('registry', 'add', m, `${m}/${m}.model.json`)).exitCode).toBe(0);
      }
      const link = await run('registry', 'link', 'customer:obj_customer', 'product:obj_account', '--relationship', 'holds', '--cardinality', 'M:N', '--owner', 'customer', '--pattern', 'bridge');
      expect(link.exitCode).toBe(0);
      expect(readFileSync(join(fresh, 'registry.json'), 'utf8')).toBe(readFileSync(new URL('registry.json', LENDING), 'utf8').replace('"1.0"', '"1.2"')); // new files are written at the current minor (D56; registry 1.2 adds models[].dq)
      const list = await run('registry', 'list');
      expectGolden(import.meta.url, 'registry-list.json', list.stdout);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it('link rejects an unresolved endpoint and an owner without a pattern', async () => {
    const before = read('registry.json');
    expect((await stc('registry', 'link', 'customer:obj_customer', 'product:obj_gone', '--relationship', 'x', '--cardinality', 'M:N')).exitCode).toBe(1);
    expect((await stc('registry', 'link', 'customer:obj_customer', 'product:obj_account', '--relationship', 'x', '--cardinality', 'M:N', '--owner', 'customer')).exitCode).toBe(2);
    expect(read('registry.json')).toBe(before);
  });
});

describe('stc compile', () => {
  // A test target: one artifact listing the model's object names; `--prefix bad` is refused by check.
  const echo: CompileTarget<{ prefix: string; upper?: boolean }> = {
    id: 'test-echo',
    kind: 'ddl',
    version: '1',
    optionsSchema: {
      type: 'object',
      properties: { prefix: { type: 'string', default: 'out' }, upper: { type: 'boolean' } },
      additionalProperties: false,
    },
    check: (_m, _r, o) =>
      o.prefix === 'bad' ? [{ code: 'TEST_REFUSED' as ErrorCode, severity: 'error', path: '', objectId: null, message: 'refused' }] : [],
    compile: (m, _r, o) => [
      { path: `${o.prefix}/objects.txt`, mediaType: 'text/plain', content: m.objects.map((x) => (o.upper ? x.name.toUpperCase() : x.name)).join('\n') + '\n' },
    ],
  };
  const targets = createTargetRegistry([echo as CompileTarget]);
  const compile = (...argv: string[]) => runCli([...argv, '--json'], createNodeHost(dir), targets);

  it('compiles a registered target under --out; generate is an alias', async () => {
    const r = await compile('compile', 'test-echo', CUSTOMER, '--out', 'build', '--upper');
    expect(r.exitCode).toBe(0);
    expectGolden(import.meta.url, 'compile-test-echo.json', r.stdout);
    expect(read('build/out/objects.txt')).toMatch(/^CUSTOMER\n/);
    const g = await compile('generate', 'test-echo', '--prefix=gen', CUSTOMER, '--out', 'build');
    expect(g.exitCode).toBe(0);
    expect(read('build/gen/objects.txt')).toMatch(/^Customer\n/);
  });

  it('--help lists every registered target with its options from the schema; naming a target lists only that one', async () => {
    const other: CompileTarget = { ...(echo as CompileTarget), id: 'test-other', optionsSchema: { type: 'object', properties: { dryRun: { type: 'boolean' } } } };
    const help = (...argv: string[]) => runCli(['compile', ...argv, '--help'], createNodeHost(dir), createTargetRegistry([echo as CompileTarget, other]));
    const all = await help();
    expect(all.exitCode).toBe(0);
    expect(all.stdout).toMatch(/Options of target test-echo:\n[^]*--prefix <value>[^]*--\[no-\]upper[^]*Options of target test-other:\n {2}--\[no-\]dry-run/);
    const one = await help('test-other');
    expect(one.stdout).toContain('Options of target test-other:');
    expect(one.stdout).not.toContain('test-echo');
    expectGolden(import.meta.url, 'compile-help.txt', (await stc('compile', '--help')).stdout);
  });

  it('unknown target and bad options exit 2; a check error exits 1; nothing is written', async () => {
    expect((await compile('compile', 'nope', CUSTOMER)).exitCode).toBe(2);
    expect((await stc('compile', 'nope', CUSTOMER)).exitCode).toBe(2);
    const bad = JSON.parse((await compile('compile', 'test-echo', CUSTOMER, '--colour', 'red')).stdout);
    expect(bad).toMatchObject({ exitCode: 2, diagnostics: [{ code: 'CLI_USAGE' }] });
    expect((await compile('compile', 'test-echo', CUSTOMER, 'extra.model.json')).exitCode).toBe(2);
    const refused = JSON.parse((await compile('compile', 'test-echo', CUSTOMER, '--prefix', 'bad')).stdout);
    expect(refused).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'TEST_REFUSED', file: CUSTOMER }], writes: [] });
    expect(readdirSync(dir).sort()).toEqual(['customer', 'product', 'reference', 'registry.json']);
  });

  it('refuses an artifact path that escapes --out', async () => {
    const escape: CompileTarget = { ...(echo as CompileTarget), id: 'escape', compile: () => [{ path: '../x.txt', mediaType: 'text/plain', content: 'x\n' }] };
    await expect(runCli(['compile', 'escape', CUSTOMER], createNodeHost(dir), createTargetRegistry([escape]))).rejects.toThrow(/unsafe/);
  });
});

describe('stc schema', () => {
  it('prints a published schema; an unknown name is a usage error', async () => {
    expect((await json('schema', 'model')).result.data.schema).toEqual(schemas.model);
    expect(JSON.parse((await stc('schema', 'ops')).stdout)).toEqual(schemas.ops);
    expect((await stc('schema', 'nope')).exitCode).toBe(2);
  });
});

describe('stc explain', () => {
  it("prints one code's severity, fix and explanation; with no code, every code", async () => {
    const one = await json('explain', 'PHYSICAL_DRIFT');
    expect(one.result.data).toEqual({ code: 'PHYSICAL_DRIFT', ...CODES.PHYSICAL_DRIFT });
    const human = (await stc('explain', 'PHYSICAL_DRIFT')).stdout;
    expect(human).toContain(`fix: ${CODES.PHYSICAL_DRIFT.fix}`);
    expect(human).toContain(CODES.PHYSICAL_DRIFT.explain);
    const all = await json('explain');
    expect(all.result.data.codes.map((c: { code: string }) => c.code)).toEqual(Object.keys(CODES));
    expect((await stc('explain', 'NO_SUCH_CODE')).exitCode).toBe(2);
  });
});

describe('usage and I/O', () => {
  it('exit 2 for unknown commands and options (JSON envelope with --json), 3 for missing files', async () => {
    expect((await stc('frobnicate')).exitCode).toBe(2);
    const r = await json('show', CUSTOMER, '--bogus');
    expect(r.exitCode).toBe(2);
    expect(r.result).toMatchObject({ ok: false, exitCode: 2, diagnostics: [{ code: 'CLI_USAGE' }] });
    expect((await json('show', 'missing.model.json')).result).toMatchObject({
      exitCode: 3,
      diagnostics: [{ code: 'CLI_IO', file: 'missing.model.json' }],
    });
  });
});

describe('atomic writes', () => {
  it('a failed rename leaves the target and no temp file behind', async () => {
    mkdirSync(join(dir, 'taken.json'));
    writeFileSync(join(dir, 'taken.json', 'keep'), 'x');
    await expect(createNodeHost(dir).writeTextAtomic(join(dir, 'taken.json'), 'new\n')).rejects.toBeInstanceOf(HostError);
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(readFileSync(join(dir, 'taken.json', 'keep'), 'utf8')).toBe('x');
  });

  it('a write failure exits 3 and the model is untouched', async () => {
    const real = createNodeHost(dir);
    const failing: Host = { ...real, writeTextAtomic: async (p) => Promise.reject(new HostError(p, Object.assign(new Error('disk full'), { code: 'ENOSPC' }))) };
    const before = read(CUSTOMER);
    const r = await runCli(['add', 'entity', CUSTOMER, 'Branch', '--json'], failing);
    expect(r.exitCode).toBe(3);
    expect(JSON.parse(r.stdout).diagnostics).toMatchObject([{ code: 'CLI_IO', message: 'I/O error ENOSPC', file: CUSTOMER }]);
    expect(read(CUSTOMER)).toBe(before);
  });
});
