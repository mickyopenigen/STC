// The Import / Compile Databricks DDL commands (#184) produce exactly what `stc import ddl` and
// `stc compile ddl-databricks` (create mode) produce for the same input.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeHost, runCli } from '@stc/cli';
import { compileDdl, ddlSettingOp, importDdl, readDdlSettings } from '../src/ddl.js';
import { workspaceRegistry } from '../src/registry.js';
import { batchEdit } from '../src/session.js';
import { exampleText, MODELS } from './fake.js';

const SQL = join(import.meta.dirname, '../../generators/test/fixtures/lending.sql');
const dirs: string[] = [];
const temp = (): string => (dirs.push(mkdtempSync(join(tmpdir(), 'stc-ddl-'))), dirs.at(-1)!);
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const read = async (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
};

describe('Import Databricks DDL', () => {
  it('writes the same model and reports the same unmapped items as stc import ddl', async () => {
    const dir = temp();
    cpSync(SQL, join(dir, 'lending.sql'));
    const cli = await runCli(['import', 'ddl', 'lending.sql', '--json'], createNodeHost(dir));
    expect(cli.exitCode).toBe(0);
    const { data } = JSON.parse(cli.stdout);
    const r = importDdl(readFileSync(SQL, 'utf8'));
    if (!r.ok) throw new Error(r.errors[0]!.message);
    expect(r.text).toBe(readFileSync(join(dir, data.file), 'utf8'));
    expect(r.modelId).toBe(data.modelId);
    expect(r.unmapped).toEqual(data.unmapped);
    expect(r.unmapped.length).toBeGreaterThan(0);
    expect(r.residuals).toEqual(data.residuals);
    const human = await runCli(['import', 'ddl', 'lending.sql', '--out', 'again.model.json'], createNodeHost(dir));
    // The CLI adds one line of its own, which points to the stc unpin command.
    const lines = human.stdout.trimEnd().split('\n').slice(1);
    expect(lines.pop()).toContain('run stc unpin "again.model.json"');
    expect(r.report).toEqual(lines);
  });
});

describe('Compile Databricks DDL', () => {
  it('writes the same files as stc compile ddl-databricks --mode create', async () => {
    const dir = temp();
    cpSync(MODELS, dir, { recursive: true });
    const model = join(dir, 'customer/customer.model.json');
    expect((await runCli(['compile', 'ddl-databricks', model, '--out', 'build', '--mode', 'create'], createNodeHost(dir))).exitCode).toBe(0);
    const r = compileDdl(readFileSync(model, 'utf8'), (await workspaceRegistry(join(dir, 'customer'), read))?.view);
    if (!r.ok) throw new Error(r.errors[0]!.message);
    expect(r.artifacts.map((a) => a.path)).toContain('deploy.sql');
    for (const a of r.artifacts) expect(a.content).toBe(readFileSync(join(dir, 'build', a.path), 'utf8'));
  });

  it('changing a setting saves it in the model, so the DDL and stc compile without flags both use it (D74)', async () => {
    const dir = temp();
    cpSync(MODELS, dir, { recursive: true });
    const model = join(dir, 'product/product.model.json');
    const view = (await workspaceRegistry(join(dir, 'product'), read))?.view;
    let text = readFileSync(model, 'utf8');
    expect(readDdlSettings(text)).toEqual({ catalog: 'main', schema: 'product', checks: true });
    const change = (c: Parameters<typeof ddlSettingOp>[1]): void => {
      const r = batchEdit(text, [ddlSettingOp(text, c)], view);
      if (!r.ok) throw new Error(r.errors[0]!.message);
      if (r.edit) text = text.slice(0, r.edit.start) + r.edit.text + text.slice(r.edit.end);
    };
    const original = text;
    change({ catalog: 'lending' });
    change({ schema: 'loans' });
    change({ checks: false });
    expect(readDdlSettings(text)).toEqual({ catalog: 'lending', schema: 'loans', checks: false });
    const r = compileDdl(text, view);
    if (!r.ok) throw new Error(r.errors[0]!.message);
    writeFileSync(model, text);
    expect((await runCli(['compile', 'ddl-databricks', model, '--out', 'build'], createNodeHost(dir))).exitCode).toBe(0);
    for (const a of r.artifacts) expect(a.content).toBe(readFileSync(join(dir, 'build', a.path), 'utf8'));
    expect(r.artifacts[0]!.content).toContain('CREATE TABLE `lending`.`loans`.`loan`');
    change({ catalog: undefined, schema: undefined });
    change({ checks: undefined });
    expect(text).toBe(original);
  });

  it('gives one script for selected objects, none when they have no table, and refuses errors the same way (#310)', async () => {
    const view = (await workspaceRegistry(join(MODELS, 'product'), read))?.view;
    const text = exampleText('product/product.model.json');
    const some = (ids: string[], t = text) => {
      const r = compileDdl(t, view, ids);
      return r.ok ? r.artifacts.map((a) => a.path) : 'refused';
    };
    expect(some(['obj_loan'])).toEqual(['selection.sql']);
    expect(some(['obj_gone'])).toEqual([]);
    expect(some([])).toContain('deploy.sql');
    expect(some(['obj_loan'], text.replace(/"formatVersion": "[^"]*"/, '"formatVersion": 7'))).toBe('refused');
  });

  it('refuses a model with errors and returns them', () => {
    const text = exampleText('customer/customer.model.json').replace(/"formatVersion": "[^"]*"/, '"formatVersion": 7');
    const r = compileDdl(text, undefined);
    expect(r.ok).toBe(false);
  });
});
