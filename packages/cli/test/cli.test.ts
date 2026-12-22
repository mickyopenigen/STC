import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODES, type ErrorCode } from '@stc/core';
import { createTargetRegistry, type CompileTarget } from '@stc/generators';
import { schemas } from '@stc/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { createNodeHost, HostError, runCli, type Host } from '../src/index.js';

const LENDING = new URL('./fixtures/lending/', import.meta.url);
const CUSTOMER = 'customer/customer.model.json';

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

  it('a malformed op batch is a validation failure (exit 1), a missing one an I/O error (exit 3)', async () => {
    writeFileSync(join(dir, 'ops.json'), '[{"op": "addObject"}]');
    expect((await stc('apply', CUSTOMER, 'ops.json')).exitCode).toBe(1);
    writeFileSync(join(dir, 'ops.json'), '[');
    expect((await stc('apply', CUSTOMER, 'ops.json')).exitCode).toBe(1);
    expect((await stc('apply', CUSTOMER, 'none.json')).exitCode).toBe(3);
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
    // Logical edits never block on drift (ARCHITECTURE Decision 4), but leave the stored physical layer stale until
    // `stc physicalize` runs, so validate reports only PHYSICAL_DRIFT; physicalize then makes it clean.
    const v = await json('validate', f, '--strict');
    expect(v.exitCode).toBe(1);
    expect(new Set(v.result.diagnostics.map((d: { code: string }) => d.code))).toEqual(new Set(['PHYSICAL_DRIFT']));
    expect((await stc('physicalize', f)).exitCode).toBe(0);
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

describe('stc physicalize', () => {
  const PRODUCT = 'product/product.model.json';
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
    expect((await stc('apply', PRODUCT, 'ops.json')).exitCode).toBe(0);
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
    expect((await stc('diff', CUSTOMER, 'v2.model.json')).stdout).toBe('changed attribute att_preferred_currency (/name)\n');
    expect((await stc('diff', CUSTOMER, CUSTOMER)).stdout).toBe('No changes.\n');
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
