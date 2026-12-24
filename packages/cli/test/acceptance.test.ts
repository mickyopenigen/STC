// P0 acceptance criteria (briefs/P0-core-cli.md), end to end: the `stc` CLI against a copy of examples/retail-lending.
// One `it` per criterion, named `AC<n>`. Criteria that are pure-core properties (AC4, AC11) are unit-tested in
// packages/core and packages/schema; AC4 is repeated here through `stc validate` for the codes it can reach.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { unityCatalogQueries } from '@stc/generators';
import { createNodeHost, runCli } from '../src/index.js';

const EXAMPLES = new URL('../../../examples/retail-lending/models/', import.meta.url);
const CUSTOMER = 'customer/customer.model.json';
const PRODUCT = 'product/product.model.json';
const REFERENCE = 'reference/reference.model.json';
const FILES = readdirSync(EXAMPLES, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.split(sep).join('/'))
  .sort();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stc-acceptance-'));
  cpSync(EXAMPLES, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stc = (...argv: string[]) => runCli(argv, createNodeHost(dir));
const json = async (...argv: string[]) => {
  const r = await stc(...argv, '--json');
  return { ...r, result: JSON.parse(r.stdout) };
};
const read = (p: string): string => readFileSync(join(dir, p), 'utf8');
const write = (p: string, text: string): void => writeFileSync(join(dir, p), text);
const original = (p: string): string => readFileSync(new URL(p, EXAMPLES), 'utf8');
const ops = (batch: unknown[]): string => {
  write('ops.json', JSON.stringify(batch));
  return 'ops.json';
};
const replaceOnce = (text: string, from: string, to: string): string => {
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, to);
};

// Collections the serializer sorts by ID; every other array keeps its order (attributes, columns, VVL values).
const SORTED = new Set(['vvls', 'objects', 'relationships', 'physical', 'diagrams', 'models', 'links']);
function shuffle(v: unknown, key = ''): unknown {
  if (Array.isArray(v)) {
    const items = v.map((x) => shuffle(x));
    return SORTED.has(key) ? items.reverse() : items;
  }
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v)
      .reverse()
      .map(([k, x]) => [k, shuffle(x, k)]),
  );
}

type Table = { id: string; name: string; realizes: string[]; columns: { id: string; name: string }[] };
const tables = (p: string): Table[] => JSON.parse(read(p)).physical;

describe('P0 acceptance criteria (CLI against examples/retail-lending)', () => {
  it('finds every example file', () => {
    expect(FILES).toEqual([CUSTOMER, PRODUCT, REFERENCE, 'registry.json']);
  });

  it.each(FILES)('AC1: load → serialize is byte-identical for %s', async (f) => {
    const r = await json('apply', f, ops([]));
    expect(r.exitCode).toBe(0);
    expect(r.result.data.changed).toBe(false);
    expect(r.result.writes).toEqual([]);
    expect(read(f)).toBe(original(f));
    expect((await stc('validate', f, '--registry', '--strict')).exitCode).toBe(0);
  });

  it.each(FILES)('AC2: shuffled keys and collections in %s re-serialize to the canonical output', async (f) => {
    const shuffled = `${JSON.stringify(shuffle(JSON.parse(original(f))), null, 2)}\n`;
    expect(shuffled).not.toBe(original(f));
    write(f, shuffled);
    const strict = await json('validate', f, '--registry', '--strict');
    expect(strict.exitCode).toBe(1);
    expect(strict.result.diagnostics.map((d: { code: string }) => d.code)).toEqual(['FMT_NOT_CANONICAL']);
    expect((await json('apply', f, ops([]))).result.writes).toEqual([f]);
    expect(read(f)).toBe(original(f));
  });

  it("AC3: `stc apply` with one bad op in ten leaves the file byte-identical and exits 1 with the op's index", async () => {
    const batch = Array.from({ length: 10 }, (_, i) =>
      i === 3
        ? { op: 'addAttribute', objectId: 'obj_nope', name: 'Oops', logicalType: 'string' }
        : { op: 'addAttribute', objectId: 'obj_loan', name: `Note ${i}`, logicalType: 'string' },
    );
    const r = await json('apply', PRODUCT, ops(batch));
    expect(r.exitCode).toBe(1);
    expect(r.result.writes).toEqual([]);
    expect(r.result.diagnostics.map((d: { code: string; opIndex: number }) => [d.code, d.opIndex])).toEqual([['OP_TARGET_NOT_FOUND', 3]]);
    expect(read(PRODUCT)).toBe(original(PRODUCT));

    // The same batch with the bad op fixed applies all ten.
    const good = await json('apply', PRODUCT, ops(batch.map((o, i) => (i === 3 ? { ...o, objectId: 'obj_loan' } : o))));
    expect(good.exitCode).toBe(0);
    expect(good.result.data.applied).toHaveLength(10);
  });

  it('AC4: validator errors reach the CLI as diagnostics with code, severity, path, objectId and message (exit 1)', async () => {
    // Every code's own failing fixture is in packages/core/test/codes.test.ts; this checks the CLI surface.
    write(CUSTOMER, replaceOnce(read(CUSTOMER), '"vvlRef": "reference:vvl_country"', '"vvlRef": "vvl_country"'));
    const r = await json('validate', CUSTOMER, '--registry');
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics.length).toBeGreaterThan(0);
    for (const d of r.result.diagnostics) {
      expect(d).toEqual(expect.objectContaining({ code: expect.any(String), severity: expect.any(String), path: expect.any(String), message: expect.any(String) }));
      expect(d).toHaveProperty('objectId');
    }
  });

  it('AC5: bridge and scd2 physicalization match golden snapshots; re-running `stc physicalize` is a no-op', async () => {
    // Regenerate customer's physical layer from nothing and compare it to the golden and to the committed example.
    const doc = JSON.parse(read(CUSTOMER));
    write(CUSTOMER, `${JSON.stringify({ ...doc, physical: [] }, null, 2)}\n`);
    const r = await json('physicalize', '--registry');
    expect(r.exitCode).toBe(0);
    expect(r.result.writes).toEqual([CUSTOMER]);
    expect(read(CUSTOMER)).toBe(original(CUSTOMER));

    const byId = new Map(tables(CUSTOMER).map((t) => [t.id, t]));
    expectGolden(import.meta.url, 'examples.physical.scd2.customer.json', `${JSON.stringify(byId.get('tbl_customer'), null, 2)}\n`);
    expectGolden(import.meta.url, 'examples.physical.bridge.customer-address.json', `${JSON.stringify(byId.get('tbl_customer_address'), null, 2)}\n`);

    const again = await json('physicalize', '--registry');
    expect(again.exitCode).toBe(0);
    expect(again.result.writes).toEqual([]);
    expect(again.result.data.models.every((m: { changed: boolean }) => !m.changed)).toBe(true);
    expect((await stc('physicalize', '--registry', '--check')).exitCode).toBe(0);
  });

  it("AC6: the cross-model holds bridge is in customer's physical layer; changing product:obj_account's key fails --registry --check for customer", async () => {
    const holds = tables(CUSTOMER).find((t) => t.realizes.includes('lnk_holds'));
    expect(holds?.id).toBe('tbl_holds');
    expectGolden(import.meta.url, 'examples.physical.bridge.holds.json', `${JSON.stringify(holds, null, 2)}\n`);
    expect(tables(PRODUCT).some((t) => t.realizes.includes('lnk_holds'))).toBe(false);

    expect((await stc('apply', PRODUCT, ops([{ op: 'updateAttribute', id: 'att_account_number', set: { logicalType: 'bigint' }, unset: ['length'] }]))).exitCode).toBe(0);
    const before = read(CUSTOMER);
    const r = await json('physicalize', '--registry', '--check');
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: CUSTOMER, code: 'PHYSICAL_DRIFT', severity: 'error', objectId: 'col_holds__account_number' })]),
    );
    expect(read(CUSTOMER)).toBe(before);
  });

  it('AC7: FK columns are generated from relationships, not logical attributes, and pinned names are honoured', async () => {
    const product = JSON.parse(read(PRODUCT));
    const loan = product.objects.find((o: { id: string }) => o.id === 'obj_loan');
    expect(loan.attributes.map((a: { name: string }) => a.name)).not.toContain('Account number');
    expect(tables(PRODUCT).find((t) => t.id === 'tbl_loan')?.columns[1]).toEqual(
      expect.objectContaining({ id: 'col_loan__account_number', name: 'account_number' }),
    );

    const pin = { op: 'setPhysicalization', target: 'rel_account_loans', physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_account_number', name: 'acct_no' }] } } };
    expect((await stc('apply', PRODUCT, ops([pin]))).exitCode).toBe(0);
    expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
    expect(tables(PRODUCT).find((t) => t.id === 'tbl_loan')?.columns[1]).toEqual(expect.objectContaining({ id: 'col_loan__account_number', name: 'acct_no' }));
    expect((await stc('validate', '--registry', '--strict')).exitCode).toBe(0);
  });

  it('AC8: hand-editing a physical column makes `stc physicalize --check` exit 1', async () => {
    const edited = replaceOnce(read(CUSTOMER), '"name": "full_name"', '"name": "fullname"');
    write(CUSTOMER, edited);
    const r = await json('physicalize', CUSTOMER, '--registry', '--check');
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics).toEqual([expect.objectContaining({ code: 'PHYSICAL_DRIFT', objectId: 'col_customer__full_name' })]);
    expect(read(CUSTOMER)).toBe(edited);
  });

  it('AC9: `stc diff` between two example versions reports changes by ID; a rename is `changed name`', async () => {
    cpSync(join(dir, CUSTOMER), join(dir, 'v1.model.json'));
    const edit = [
      { op: 'updateObject', id: 'obj_address', set: { name: 'Postal address' } },
      { op: 'addAttribute', objectId: 'obj_customer', name: 'Phone', logicalType: 'string' },
    ];
    expect((await stc('apply', CUSTOMER, ops(edit))).exitCode).toBe(0);
    const r = await json('diff', 'v1.model.json', CUSTOMER);
    expect(r.exitCode).toBe(0);
    expectGolden(import.meta.url, 'examples.diff.json', r.stdout);
    const changes = r.result.data.changes as { kind: string; id: string; fields?: { path: string }[] }[];
    expect(changes.find((c) => c.id === 'obj_address')).toEqual(expect.objectContaining({ kind: 'changed', fields: [expect.objectContaining({ path: '/name' })] }));
    expect(changes.filter((c) => c.kind === 'removed')).toEqual([]);
    expect((await stc('diff', 'v1.model.json', CUSTOMER, '--format', 'json')).stdout).toContain('changed object obj_address (/name)');
    expect((await stc('diff', 'v1.model.json', CUSTOMER)).stdout).toContain('| object **Postal address** (`obj_address`) | changed | `/name` |');
  });

  it('AC10: `stc validate --registry` fails when a cross-model ref points to a missing object', async () => {
    write(CUSTOMER, replaceOnce(read(CUSTOMER), '"vvlRef": "reference:vvl_country"', '"vvlRef": "reference:vvl_gone"'));
    const r = await json('validate', CUSTOMER, '--registry');
    expect(r.exitCode).toBe(1);
    expect(r.result.diagnostics.filter((d: { severity: string }) => d.severity === 'error')).toEqual([
      expect.objectContaining({ code: expect.stringMatching(/^REF_/), path: expect.stringContaining('/vvlRef') }),
    ]);
    // Without a registry the same ref cannot be checked: a warning, not a failure.
    expect((await json('validate', CUSTOMER)).exitCode).toBe(0);
  });
});

// P3a acceptance criteria (briefs/P3a-ddl-import-merge.md), end to end through `stc` against examples/retail-lending.
// One or more `it` per criterion, named `AC<n>`. Where each criterion is covered:
//   AC1 DDL goldens, Databricks run, grammar ... here (all three models); generators test/ddl-databricks.test.ts writes
//       the goldens; CI parses every golden .sql with sqlglot's databricks dialect (tools/check-ddl.py); running it on a
//       SQL warehouse is the documented manual check in packages/cli/README.md ("Running it on Databricks").
//   AC2 alter mode, destructive refusal ........ here; alter matrix in generators test/ddl-databricks.test.ts
//   AC3 merge matrix (>= 20 scenarios) ......... core test/merge.test.ts (28 scenarios, each merged file valid and
//       canonical); here, the scenario kinds through `stc merge` on the examples. Noosphere parallel assertions: todo,
//       #91 (needs the real ontology kind from P2, #27).
//   AC4 compile -> import -> physicalize -> compile  here; generators test/import.test.ts
//   AC5 Unity Catalog import, recorded fixture . here; mapping in generators test/import.test.ts (irFromUnityCatalog)
//   AC6 subtype patterns match goldens ......... here (on the product example); core test/physicalize.test.ts
describe('P3a acceptance criteria (CLI against examples/retail-lending)', () => {
  const ddl = (p: string): string => readFileSync(new URL(`../../generators/test/__golden__/${p}`, import.meta.url), 'utf8');

  it('AC1: compiles the example domain to the golden DDL, discovering the registry', async () => {
    const r = await json('compile', 'ddl-databricks', CUSTOMER, '--out', 'build', '--mode', 'create');
    expect(r.exitCode).toBe(0);
    expectGolden(import.meta.url, 'compile-ddl-databricks.json', r.stdout);
    for (const p of r.result.data.artifacts.map((a: { path: string }) => a.path)) expect(read(`build/${p}`)).toBe(ddl(`customer/${p}`));
  });

  it.each([
    ['customer', CUSTOMER],
    ['product', PRODUCT],
    ['reference', REFERENCE],
  ])('AC1: every example model (%s) compiles to its golden DDL, byte for byte and repeatably', async (id, file) => {
    for (const out of ['build', 'again']) {
      const r = await json('compile', 'ddl-databricks', file, '--out', out);
      expect(r.exitCode).toBe(0);
      const paths = r.result.data.artifacts.map((a: { path: string }) => a.path) as string[];
      expect(paths).toContain('deploy.sql');
      for (const p of paths) expect(read(`${out}/${p}`)).toBe(ddl(`${id}/${p}`));
    }
  });

  it('AC4: round-trips the example domain through stc import ddl', async () => {
    for (const [id, file] of [['product', PRODUCT], ['customer', CUSTOMER], ['reference', REFERENCE]] as const) {
      expect((await stc('compile', 'ddl-databricks', file, '--out', `build/${id}`)).exitCode).toBe(0);
      const before = read(`build/${id}/deploy.sql`);
      rmSync(join(dir, file));
      const r = await json('import', 'ddl', `build/${id}/deploy.sql`, '--out', file, '--id', id);
      expect(r.exitCode).toBe(0);
      if (id === 'product') expectGolden(import.meta.url, 'import-ddl-product.json', r.stdout);
      // The holds bridge comes from the registry link (lnk_holds), so the import reports it until physicalize sees the registry.
      expect(r.result.data.residuals.map((x: { table: string }) => x.table)).toEqual(id === 'customer' ? ['holds'] : []);
      expect((await stc('physicalize', file)).exitCode).toBe(0);
      expect((await stc('compile', 'ddl-databricks', file, '--out', `again/${id}`)).exitCode).toBe(0);
      expect(read(`again/${id}/deploy.sql`)).toBe(before);
    }
  });

  it('import ddl prints a plain grouped report, and --json has no trace of it (#227)', async () => {
    write('lending.sql', readFileSync(new URL('../../generators/test/fixtures/lending.sql', import.meta.url), 'utf8'));
    const human = await stc('import', 'ddl', 'lending.sql', '--out', 'a.model.json');
    expect(human.exitCode).toBe(0);
    expectGolden(import.meta.url, 'import-ddl-lending.txt', human.stdout);
    const r = await json('import', 'ddl', 'lending.sql', '--out', 'b.model.json');
    expect(Object.keys(r.result)).toEqual(['ok', 'exitCode', 'data', 'diagnostics', 'writes']);
    expect(Object.keys(r.result.data)).toEqual(['file', 'modelId', 'ops', 'residuals', 'unmapped']);
  });

  describe('AC5: stc import unity-catalog against recorded information_schema responses', () => {
    const RECORDED = JSON.parse(readFileSync(new URL('fixtures/unity-catalog/product.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    const QUERIES = unityCatalogQueries('main');
    const URL_ = 'https://dbc-fictional.cloud.databricks.invalid';
    /** Without the list of rules not enforced, which names the value lists the import cannot see. */
    const tablesOnly = (sql: string): string => sql.slice(sql.indexOf('\nCREATE TABLE'));
    const sent: { statement?: string; parameters?: unknown; warehouse_id?: string }[] = [];
    /** Serves RECORDED (or `status` with an error body) and checks every request's URL and token. */
    const uc = (env: Record<string, string>, status = 200) => {
      sent.length = 0;
      const fetch = (async (url: string, init: RequestInit) => {
        expect(url.startsWith(URL_)).toBe(true);
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer fictional-token');
        let key = url.slice(URL_.length);
        if (init.method === 'POST') {
          const body = JSON.parse(init.body as string);
          sent.push(body);
          key = Object.keys(QUERIES).find((k) => QUERIES[k as keyof typeof QUERIES] === body.statement)!;
        }
        return new Response(JSON.stringify(status === 200 ? RECORDED[key] : { error_code: 'PERMISSION_DENIED', message: 'No access to the warehouse.' }), { status });
      }) as typeof globalThis.fetch;
      const host = { ...createNodeHost(dir), env: (k: string) => env[k], fetch };
      const run = (...argv: string[]) => runCli([...argv, '--json'], host);
      const args = ['import', 'unity-catalog', '--warehouse', 'wh-fictional', '--catalog', 'main', '--schema', 'product'];
      const json = async (...argv: string[]) => {
        const r = await run(...args, ...argv);
        return { ...r, result: JSON.parse(r.stdout) };
      };
      return Object.assign(json, { human: (...argv: string[]) => runCli([...args, ...argv], host) });
    };

    it('AC5: round-trips the product schema via a ~/.databrickscfg profile, issuing only SELECTs', async () => {
      write('databrickscfg', `[DEFAULT]\nhost = https://elsewhere.invalid\n\n[dev]\nhost = ${URL_.slice('https://'.length)}/\ntoken = fictional-token\n`);
      // information_schema has no CHECK constraints, so they are left out on both sides.
      expect((await stc('compile', 'ddl-databricks', PRODUCT, '--out', 'build', '--no-checks')).exitCode).toBe(0);
      const before = tablesOnly(read('build/deploy.sql'));
      rmSync(join(dir, PRODUCT));
      const r = await uc({ DATABRICKS_CONFIG_FILE: join(dir, 'databrickscfg'), DATABRICKS_CONFIG_PROFILE: 'dev' })('--out', PRODUCT);
      expect(r.exitCode).toBe(0);
      expectGolden(import.meta.url, 'import-unity-catalog-product.json', r.stdout);
      expect(sent.map((b) => [b.statement?.startsWith('SELECT '), b.warehouse_id, b.parameters])).toEqual(
        Object.keys(QUERIES).map(() => [true, 'wh-fictional', [{ name: 'schema', value: 'product' }]]),
      );
      expect((await stc('physicalize', PRODUCT)).exitCode).toBe(0);
      expect((await stc('compile', 'ddl-databricks', PRODUCT, '--out', 'again', '--no-checks')).exitCode).toBe(0);
      expect(tablesOnly(read('again/deploy.sql'))).toBe(before);
    }, 10_000);

    it('prints the same plain report as import ddl', async () => {
      const r = await uc({ DATABRICKS_HOST: URL_, DATABRICKS_TOKEN: 'fictional-token' }).human('--out', 'uc.model.json');
      expect(r.stdout).toBe(
        'Imported into uc.model.json (model product, 11 op(s)).\n' +
          '1 lost, 0 changed, 0 proposed, 0 harmless difference(s).\n' +
          'Lost:\n' +
          '  information_schema: CHECK constraints, CLUSTER BY and table properties are not in information_schema; not imported.\n',
      );
    });

    it('exits 2 without credentials and 3 on an API error, writing nothing', async () => {
      const before = read(PRODUCT);
      const none = await uc({ DATABRICKS_CONFIG_FILE: join(dir, 'missing.cfg') })('--into', PRODUCT);
      expect(none.result).toMatchObject({ exitCode: 2, diagnostics: [{ code: 'CLI_USAGE' }], writes: [] });
      expect(sent).toEqual([]);
      const denied = await uc({ DATABRICKS_HOST: URL_, DATABRICKS_TOKEN: 'fictional-token' }, 403)('--into', PRODUCT);
      expect(denied.result).toMatchObject({
        exitCode: 3,
        diagnostics: [{ code: 'CLI_IO', message: 'Databricks SQL Statement API: HTTP 403: No access to the warehouse.' }],
        writes: [],
      });
      expect(read(PRODUCT)).toBe(before);
    });
  });

  it('refuses to overwrite a model without --into, and --into adds only new tables', async () => {
    write('more.sql', 'CREATE TABLE `main`.`product`.`statement` (`statement_id` STRING NOT NULL, CONSTRAINT `statement_pk` PRIMARY KEY (`statement_id`));');
    expect((await json('import', 'ddl', 'more.sql', '--out', PRODUCT)).result).toMatchObject({ exitCode: 2, writes: [] });
    const r = await json('import', 'ddl', 'more.sql', '--into', PRODUCT);
    expect(r.result).toMatchObject({ exitCode: 0, data: { modelId: 'product', ops: 2, unmapped: [], residuals: [] }, writes: [PRODUCT] });
    expect(tables(PRODUCT).map((t) => t.name)).toEqual(['account', 'loan', 'statement']);
  });

  it('refuses a cross-model FK without a registry and writes nothing', async () => {
    rmSync(join(dir, 'registry.json'));
    const r = await json('compile', 'ddl-databricks', CUSTOMER, '--out', 'build', '--no-checks');
    expect(r.result).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'REF_CROSS_UNCHECKED', severity: 'error' }], writes: [] });
  });

  it('D74: catalog, schema and CHECKs come from the model settings; a flag wins, and --no-checks turns CHECKs off', async () => {
    const deploy = async (...flags: string[]): Promise<string> => {
      expect((await stc('compile', 'ddl-databricks', PRODUCT, '--out', 'build', ...flags)).exitCode).toBe(0);
      return read('build/deploy.sql');
    };
    expect(await deploy()).toContain('ALTER TABLE `main`.`product`.`loan` ADD CONSTRAINT `loan_product_type_ck` CHECK');
    expect(await deploy('--no-checks')).not.toContain('CHECK (');
    const before = JSON.parse(read(PRODUCT));
    const r = await json('apply', PRODUCT, ops([{ op: 'updateSettings', set: { ddl: { catalog: 'lending', schema: 'loans', checks: false } } }]));
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(read(PRODUCT))).toEqual({ ...before, settings: { ...before.settings, ddl: { catalog: 'lending', checks: false, schema: 'loans' } } });
    const saved = await deploy();
    expect(saved).toContain('CREATE TABLE `lending`.`loans`.`loan`');
    expect(saved).not.toContain('CHECK (');
    expect(saved).toContain('--   loan.product_type: code list (CHECK constraints are off)');
    expect(await deploy('--catalog', 'dev', '--checks')).toContain('ALTER TABLE `dev`.`loans`.`loan` ADD CONSTRAINT `loan_product_type_ck` CHECK');
  });

  // AC2: alter mode. The example predates formatVersion 1.12, so without a CHECK flag or setting alter re-adds every CHECK (D74).
  // D69: alter mode always writes both files.
  const EXPAND = "-- Generated by STC ddl-databricks 0.1.0 from model 'product', alter mode, expand step: run first. Do not edit; change the model and recompile.\n";
  const CONTRACT =
    "-- Generated by STC ddl-databricks 0.1.0 from model 'product', alter mode, contract step: run after alter.expand.sql and your fill. Do not edit; change the model and recompile.\n";
  const BOTH = [{ path: 'alter.expand.sql' }, { path: 'alter.contract.sql' }];

  it('AC2: alter --from a file emits only the expected ALTERs', async () => {
    write('product.v1.json', read(PRODUCT));
    expect((await stc('apply', PRODUCT, ops([{ op: 'addAttribute', objectId: 'obj_loan', name: 'Term months', logicalType: 'integer' }]))).exitCode).toBe(0);
    expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
    const r = await json('compile', 'ddl-databricks', PRODUCT, '--out', 'build', '--mode', 'alter', '--from', 'product.v1.json', '--no-checks');
    expect(r.result).toMatchObject({ exitCode: 0, diagnostics: [], data: { artifacts: BOTH } });
    expect(read('build/alter.expand.sql')).toBe(`${EXPAND}\nALTER TABLE \`main\`.\`product\`.\`loan\` ADD COLUMN \`term_months\` INT;\n`);
    expect(read('build/alter.contract.sql')).toBe(CONTRACT);
  });

  it('D69: a new NOT NULL column warns ALTER_NEEDS_BACKFILL (exit 0); settings.diagnostics can switch it off or make it an error', async () => {
    write('product.v1.json', read(PRODUCT));
    const add = [{ op: 'addAttribute', objectId: 'obj_loan', name: 'Term months', logicalType: 'integer', fields: { nullable: false } }];
    expect((await stc('apply', PRODUCT, ops(add))).exitCode).toBe(0);
    expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
    const args = ['compile', 'ddl-databricks', PRODUCT, '--out', 'build', '--mode', 'alter', '--from', 'product.v1.json', '--no-checks'];
    const r = await json(...args);
    expect(r.result).toMatchObject({
      exitCode: 0,
      diagnostics: [{ code: 'ALTER_NEEDS_BACKFILL', severity: 'warning', details: { columns: [{ table: 'loan', column: 'term_months' }] } }],
      data: { artifacts: BOTH },
    });
    const files = [read('build/alter.expand.sql'), read('build/alter.contract.sql')];
    expect(files[1]).toContain('ALTER COLUMN `term_months` SET NOT NULL;');
    const level = (l: string): void => {
      const m = JSON.parse(read(PRODUCT));
      m.settings.diagnostics = { ALTER_NEEDS_BACKFILL: l };
      write(PRODUCT, `${JSON.stringify(m, null, 2)}\n`);
    };
    level('off');
    rmSync(join(dir, 'build'), { recursive: true });
    expect((await json(...args)).result).toMatchObject({ exitCode: 0, diagnostics: [], data: { artifacts: BOTH } });
    expect([read('build/alter.expand.sql'), read('build/alter.contract.sql')]).toEqual(files);
    level('error');
    rmSync(join(dir, 'build'), { recursive: true });
    expect((await json(...args)).result).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'ALTER_NEEDS_BACKFILL', severity: 'error' }], writes: [] });
  });

  it('AC2: a dropped column without --allow-destructive exits 1 and writes nothing', async () => {
    write('product.v1.json', read(PRODUCT));
    expect((await stc('apply', PRODUCT, ops([{ op: 'removeAttribute', id: 'att_maturity_date' }]))).exitCode).toBe(0);
    expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
    const args = ['compile', 'ddl-databricks', PRODUCT, '--out', 'build', '--mode', 'alter', '--from', 'product.v1.json', '--no-checks'];
    const r = await json(...args);
    expect(r.result).toMatchObject({ exitCode: 1, diagnostics: [{ code: 'DDL_DESTRUCTIVE_CHANGE', objectId: 'col_loan__maturity_date', file: PRODUCT }], writes: [] });
    expect((await json(...args, '--allow-destructive')).exitCode).toBe(0);
    // Nothing to expand but the table setting the drop needs (D83).
    expect(read('build/alter.expand.sql').replace(/\n-- Databricks needs[^]*?\n(?=\n)/, '')).toBe(`${EXPAND}\nALTER TABLE \`main\`.\`product\`.\`loan\` SET TBLPROPERTIES ('delta.columnMapping.mode' = 'name');\n`);
    expect(read('build/alter.contract.sql')).toBe(`${CONTRACT}\nALTER TABLE \`main\`.\`product\`.\`loan\` DROP COLUMN \`maturity_date\`;\n`);
    expect((await json('compile', 'ddl-databricks', PRODUCT, '--mode', 'alter')).exitCode).toBe(2);
  });

  it('AC2: alter --from a Git ref loads the model file at that revision', async () => {
    const repo = (...argv: string[]) => runCli([...argv, '--json'], createNodeHost(fileURLToPath(EXAMPLES)));
    const out = join(dir, 'build');
    const r = await repo('compile', 'ddl-databricks', PRODUCT, '--out', out, '--mode', 'alter', '--from', 'HEAD', '--no-checks');
    expect(r.exitCode).toBe(0);
    expect(readFileSync(join(out, 'alter.expand.sql'), 'utf8')).toBe(EXPAND);
    expect(readFileSync(join(out, 'alter.contract.sql'), 'utf8')).toBe(CONTRACT);
    expect((await repo('compile', 'ddl-databricks', PRODUCT, '--out', out, '--mode', 'alter', '--from', 'no-such-ref')).exitCode).toBe(3);
  });

  // AC3: every scenario kind of the merge matrix, through `stc merge %O %A %B --path %P` on an example file. Each side
  // is the example plus an op batch applied with `stc apply`; the merged file must pass `validate --strict` (valid and
  // canonical) and `physicalize --check` (physical regenerated, not merged).
  describe('AC3: stc merge on the examples', () => {
    type Doc = { objects: { id: string; name: string; attributes: { id: string; name: string; description?: string }[] }[] };
    type Scenario = {
      file: string;
      base?: object[];
      ours: object[];
      theirs: object[];
      flags?: string[];
      conflicts: number;
      check: (doc: Doc & Record<string, unknown>) => void;
    };
    const att = (d: Doc, id: string) => d.objects.flatMap((o) => o.attributes).find((a) => a.id === id);
    const codes = (d: Record<string, unknown>, vvl: string) =>
      (d.vvls as { id: string; values: { code: string; label?: string }[] }[]).find((v) => v.id === vvl)!.values;
    const y = (d: Record<string, unknown>, ref: string) =>
      (d.diagrams as { nodes: { ref: string; y: number }[] }[])[0]!.nodes.find((n) => n.ref === ref)!.y;
    const diagram = [{ op: 'addDiagram', id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }, { ref: 'obj_address', x: 200, y: 0 }] }];
    const moveCustomer = (to: number) => [{ op: 'setLayout', diagramId: 'dgm_main', nodes: [{ ref: 'obj_customer', x: 0, y: to }, { ref: 'obj_address', x: 200, y: 0 }] }];
    const SCENARIOS: Record<string, Scenario> = {
      'parallel attribute adds on different objects': {
        file: CUSTOMER,
        ours: [{ op: 'addAttribute', objectId: 'obj_customer', name: 'Phone', logicalType: 'string' }],
        theirs: [{ op: 'addAttribute', objectId: 'obj_address', name: 'Region', logicalType: 'string' }],
        conflicts: 0,
        check: () => {
          const cols = new Map(tables(CUSTOMER).map((t) => [t.id, t.columns.map((c) => c.name)]));
          expect(cols.get('tbl_customer')).toContain('phone');
          expect(cols.get('tbl_address')).toContain('region');
        },
      },
      'rename vs. edit of another field': {
        file: CUSTOMER,
        ours: [{ op: 'updateObject', id: 'obj_address', set: { name: 'Postal address' } }],
        theirs: [{ op: 'updateAttribute', id: 'att_city', set: { description: 'Town or city.' } }],
        conflicts: 0,
        check: (d) => {
          expect(d.objects.find((o) => o.id === 'obj_address')?.name).toBe('Postal address');
          expect(att(d, 'att_city')?.description).toBe('Town or city.');
        },
      },
      'different renames of one attribute (true conflict, ours kept)': {
        file: CUSTOMER,
        ours: [{ op: 'updateAttribute', id: 'att_email', set: { name: 'Email address' } }],
        theirs: [{ op: 'updateAttribute', id: 'att_email', set: { name: 'Contact email' } }],
        conflicts: 1,
        check: (d) => expect(att(d, 'att_email')?.name).toBe('Email address'),
      },
      'delete vs. modify (true conflict, ours kept)': {
        file: CUSTOMER,
        ours: [{ op: 'removeAttribute', id: 'att_birth_date' }],
        theirs: [{ op: 'updateAttribute', id: 'att_birth_date', set: { description: 'Date of birth.' } }],
        conflicts: 1,
        check: (d) => expect(att(d, 'att_birth_date')).toBeUndefined(),
      },
      'layout vs. layout on one node resolves to ours by default': {
        file: CUSTOMER,
        base: diagram,
        ours: moveCustomer(40),
        theirs: moveCustomer(80),
        conflicts: 0,
        check: (d) => expect(y(d, 'obj_customer')).toBe(40),
      },
      'layout vs. layout with --layout theirs': {
        file: CUSTOMER,
        base: diagram,
        ours: moveCustomer(40),
        theirs: moveCustomer(80),
        flags: ['--layout', 'theirs'],
        conflicts: 0,
        check: (d) => expect(y(d, 'obj_customer')).toBe(80),
      },
      'parallel VVL value adds': {
        file: REFERENCE,
        ours: [{ op: 'addVvlValue', vvlId: 'vvl_currency', code: 'CHF' }],
        theirs: [{ op: 'addVvlValue', vvlId: 'vvl_currency', code: 'JPY' }],
        conflicts: 0,
        check: (d) => expect(codes(d, 'vvl_currency').map((v) => v.code)).toEqual(expect.arrayContaining(['EUR', 'CHF', 'JPY'])),
      },
      'different labels for one VVL value (true conflict, ours kept)': {
        file: REFERENCE,
        ours: [{ op: 'updateVvlValue', vvlId: 'vvl_currency', code: 'EUR', set: { label: 'Single currency' } }],
        theirs: [{ op: 'updateVvlValue', vvlId: 'vvl_currency', code: 'EUR', set: { label: 'Euro (EUR)' } }],
        conflicts: 1,
        check: (d) => expect(codes(d, 'vvl_currency').find((v) => v.code === 'EUR')?.label).toBe('Single currency'),
      },
    };

    /** The example file after `batch`, leaving the file itself as it was. */
    const sideOf = async (file: string, batch: object[]): Promise<string> => {
      const before = read(file);
      if (batch.length) expect((await json('apply', file, ops(batch))).result).toMatchObject({ exitCode: 0, diagnostics: [] });
      const text = read(file);
      write(file, before);
      return text;
    };

    it.each(Object.keys(SCENARIOS))('AC3: %s', async (name) => {
      const s = SCENARIOS[name]!;
      if (s.base) expect((await stc('apply', s.file, ops(s.base))).exitCode).toBe(0);
      write('.merge_base', read(s.file));
      write('.merge_ours', await sideOf(s.file, s.ours));
      write('.merge_theirs', await sideOf(s.file, s.theirs));
      const r = await json('merge', '.merge_base', '.merge_ours', '.merge_theirs', '--path', s.file, ...(s.flags ?? []));
      expect(r.result).toMatchObject({ exitCode: s.conflicts ? 1 : 0, data: { file: s.file, conflicts: s.conflicts, stale: [] } });
      // %A is rewritten only when the merge differs from it; a conflict also writes the report.
      if (s.conflicts) expect(r.result.writes).toContain(`${s.file}.stc-conflicts.json`);

      const merged = read('.merge_ours');
      expect(merged).not.toContain('<<<<<<<');
      const report = join(dir, `${s.file}.stc-conflicts.json`);
      if (s.conflicts) expect(JSON.parse(readFileSync(report, 'utf8')).conflicts).toHaveLength(s.conflicts);
      else expect(() => readFileSync(report)).toThrow();
      write(s.file, merged);
      expect((await stc('validate', '--registry', '--strict')).exitCode).toBe(0);
      expect((await stc('physicalize', '--registry', '--check')).exitCode).toBe(0);
      s.check(JSON.parse(merged));
    });

    it.todo('AC3: Noosphere parallel assertions merge by ID (#91, needs the ontology kind from #27)');
  });

  // AC6: the subtype patterns on the product example: Loan becomes the supertype of Mortgage and Personal loan.
  it.each(['subtype.rollup', 'subtype.split'])('AC6: %s on the product example matches its golden physical layer and DDL', async (pattern) => {
    const batch = [
      { op: 'addObject', id: 'obj_mortgage', name: 'Mortgage', layers: ['logical'], fields: { supertype: 'obj_loan' } },
      { op: 'addAttribute', objectId: 'obj_mortgage', name: 'Property postcode', logicalType: 'string' },
      { op: 'addObject', id: 'obj_personal_loan', name: 'Personal loan', layers: ['logical'], fields: { supertype: 'obj_loan' } },
      { op: 'addAttribute', objectId: 'obj_personal_loan', name: 'Purpose', logicalType: 'string' },
      { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern } },
    ];
    expect((await json('apply', PRODUCT, ops(batch))).result).toMatchObject({ exitCode: 0, diagnostics: [] });
    expect((await stc('physicalize', '--registry')).exitCode).toBe(0);
    expect((await stc('validate', '--registry', '--strict')).exitCode).toBe(0);
    expectGolden(import.meta.url, `examples.physical.${pattern}.product.json`, `${JSON.stringify(tables(PRODUCT), null, 2)}\n`);
    expect((await json('physicalize', '--registry')).result.writes).toEqual([]);

    // The golden DDL is parsed in CI by tools/check-ddl.py like the generator goldens.
    expect((await stc('compile', 'ddl-databricks', PRODUCT, '--out', 'build')).exitCode).toBe(0);
    expectGolden(import.meta.url, `examples.ddl.${pattern}.product.sql`, read('build/deploy.sql'));
  });
});

describe('kinds without a storage pattern, and tables without columns (D78, #268)', () => {
  it('validate and compile refuse an empty object, which editing keeps; naming its supertype gives it a linked table', async () => {
    const FILE = 'lending.model.json';
    await stc('init', 'Lending');
    await stc('add', 'entity', FILE, 'Loan');
    await stc('add', 'attribute', FILE, 'Loan no', '--object', 'obj_loan', '--logical-type', 'string');
    await stc('set', FILE, 'Loan no', 'keyRole=primary');
    const added = await stc('add', 'entity', FILE, 'Term loan');
    expect(added.exitCode).toBe(0);
    expect(read(FILE)).toContain('obj_term_loan');
    for (const argv of [['validate', FILE], ['compile', 'ddl-databricks', FILE, '--out', 'build'], ['physicalize', FILE]]) {
      const r = await stc(...argv);
      expect([r.exitCode, r.stdout + r.stderr]).toEqual([1, expect.stringContaining('TABLE_NO_COLUMNS')]);
    }
    expect(existsSync(join(dir, 'build'))).toBe(false);

    expect((await stc('set', FILE, 'Term loan', 'supertype=obj_loan')).exitCode).toBe(0);
    expect((await json('validate', FILE, '--strict')).result.diagnostics).toEqual([]);
    expect((await stc('compile', 'ddl-databricks', FILE, '--out', 'build')).exitCode).toBe(0);
    expect(read('build/tables/term_loan.sql')).toContain('FOREIGN KEY (`loan_no`) REFERENCES `main`.`lending`.`loan` (`loan_no`)');
  });
});

describe('an object that is only 1:1 to hold a pinned name gains a kind (D78, #268)', () => {
  it('stc set supertype stores a table per kind, as on the canvas, and keeps the pin; an explicit 1:1 on a parent with kinds stays', async () => {
    write('lending.sql', 'CREATE TABLE main.lending.LoanTbl (loan_no STRING NOT NULL, CONSTRAINT loan_pk PRIMARY KEY (loan_no)) USING DELTA;');
    const FILE = 'lending.model.json';
    expect((await stc('import', 'ddl', 'lending.sql', '--out', FILE)).exitCode).toBe(0);
    type Doc = { objects: { id: string; name: string; physicalization?: object }[]; physical: { name: string; columns: { name: string }[]; foreignKeys?: unknown[] }[] };
    const doc = (): Doc => JSON.parse(read(FILE)) as Doc;
    const loan = doc().objects[0]!;
    expect(loan.physicalization).toMatchObject({ pattern: '1:1', params: { tableName: 'LoanTbl' } });

    await stc('add', 'entity', FILE, 'Term loan');
    const set = await stc('set', FILE, 'Term loan', `supertype=${loan.id}`);
    expect(set.stdout).toContain(`${loan.name} now stores its kinds as a table per kind.`);
    expect(doc().objects.find((o) => o.id === loan.id)!.physicalization).toEqual({ ...loan.physicalization, pattern: 'subtype.split' });
    const term = doc().physical.find((t) => t.name === 'term_loan')!;
    expect([term.columns.map((c) => c.name), term.foreignKeys?.length]).toEqual([['loan_no'], 1]);

    // Once the parent has a kind, 1:1 can only have been chosen.
    write('ops.json', JSON.stringify([{ op: 'setPhysicalization', target: loan.id, physicalization: loan.physicalization }]));
    await stc('apply', FILE, 'ops.json');
    await stc('add', 'entity', FILE, 'Bridging loan');
    await stc('set', FILE, 'Bridging loan', `supertype=${loan.id}`);
    expect(doc().objects.find((o) => o.id === loan.id)!.physicalization).toEqual(loan.physicalization);
  });
});

describe('identifying links (D75, #217)', () => {
  it('Loan > Instalment > Payment, keyed by the gesture only, validates clean and compiles', async () => {
    const run = async (...argv: string[]): Promise<string> => {
      const r = await stc(...argv);
      expect(r).toMatchObject({ exitCode: 0, stderr: '' });
      return r.stdout;
    };
    await run('init', 'Lending');
    const FILE = 'lending.model.json';
    for (const [name, type] of [['Loan', 'string'], ['Instalment', 'integer'], ['Payment', 'integer']] as const) {
      await run('add', 'entity', FILE, name);
      await run('add', 'attribute', FILE, `${name} no`, '--object', `obj_${name.toLowerCase()}`, '--logical-type', type);
      await run('set', FILE, `${name}.${name} no`, 'keyRole=primary');
    }
    await run('add', 'rel', FILE, 'repaid by', '--from', 'obj_loan', '--to', 'obj_instalment', '--cardinality', '1:N', '--identifying');
    await run('add', 'rel', FILE, 'settled by', '--from', 'obj_instalment', '--to', 'obj_payment', '--cardinality', '1:N');
    await run('set', FILE, 'settled by', 'identifying=true');

    const outline = await run('show', FILE);
    expect(outline).toContain("obj_loan -[repaid by 1:N]-> obj_instalment  part of Instalment's key");
    expect(outline).toContain("obj_instalment -[settled by 1:N]-> obj_payment  part of Payment's key");
    expect((await json('validate', FILE, '--strict')).result.diagnostics).toEqual([]);
    await run('compile', 'ddl-databricks', FILE, '--out', 'build');
    // tools/check-ddl.py parses this golden in CI.
    const sql = readdirSync(join(dir, 'build'), { recursive: true, encoding: 'utf8' }).map((f) => f.split(sep).join('/')).filter((f) => f.endsWith('.sql')).sort();
    expectGolden(import.meta.url, 'identifying.ddl.sql', sql.map((f) => read(`build/${f}`)).join('\n'));
  });

  it('stc set supertype: a kind of an object that keeps history stays in the key of its child (#296)', async () => {
    const FILE = 'lending.model.json';
    await stc('init', 'Lending');
    for (const [name, id] of [['Loan', 'obj_loan'], ['Bridging loan', 'obj_bridging_loan'], ['Fee', 'obj_fee']] as const) {
      await stc('add', 'entity', FILE, name);
      await stc('add', 'attribute', FILE, `${name} no`, '--object', id, '--logical-type', 'string');
      await stc('set', FILE, `${name}.${name} no`, 'keyRole=primary');
    }
    write('ops.json', JSON.stringify([{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', history: 'scd2' } }]));
    expect((await stc('apply', FILE, 'ops.json')).exitCode).toBe(0);
    expect((await stc('add', 'rel', FILE, 'costs', '--from', 'obj_bridging_loan', '--to', 'obj_fee', '--cardinality', '1:N', '--identifying')).exitCode).toBe(0);
    expect((await stc('set', FILE, 'Bridging loan', 'supertype=obj_loan')).exitCode).toBe(0);
    expect((await stc('show', FILE)).stdout).toContain("part of Fee's key");
    expect((await json('validate', FILE)).result.exitCode).toBe(0);
  });
});
