// Launches the P1 integration suite (integration/suite.ts) in a downloaded VS Code via @vscode/test-electron.
// Workspace: a temp git repo of examples/retail-lending on `main`, plus a branch `other` whose customer model has an
// extra object, so the suite can check out between them. Needs `pnpm --filter @stc/vscode build` first; on Linux
// without a display run it under xvfb-run. Run: node --experimental-strip-types integration/run.ts
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTests } from '@vscode/test-electron';
import { createNodeHost, runCli } from '@stc/cli';

/** The VS Code the suite runs in: the oldest the extension supports (package.json engines). */
const VSCODE_VERSION = '1.95.3';
const pkg = join(import.meta.dirname, '..');
const workspace = mkdtempSync(join(tmpdir(), 'stc-vscode-it-'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'pipe' });

try {
  cpSync(join(pkg, '../../examples/retail-lending/models'), workspace, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'stc-tests@example.invalid');
  git('config', 'user.name', 'STC tests');
  git('config', 'commit.gpgsign', 'false');
  git('add', '.');
  git('commit', '-q', '-m', 'examples');
  git('checkout', '-q', '-b', 'other');
  // The branch's change goes through the CLI, so the file is canonical and its physical layer current.
  const stc = async (...argv: string[]) => {
    const r = await runCli(argv, createNodeHost(workspace));
    if (r.exitCode !== 0) throw new Error(`stc ${argv.join(' ')}: ${r.stdout}${r.stderr}`);
  };
  await stc('add', 'entity', 'customer/customer.model.json', 'Teller');
  await stc('add', 'attribute', 'customer/customer.model.json', 'Teller no', '--object', 'obj_teller', '--logical-type', 'string');
  await stc('physicalize', 'customer/customer.model.json');
  git('commit', '-q', '-am', 'add Teller');
  git('checkout', '-q', 'main');

  // Start from the settings entry the extension wrote before #208, which it must replace.
  const user = join(pkg, '.vscode-test/user-data/User');
  mkdirSync(user, { recursive: true });
  const old = { url: 'https://schemas.stc.invalid/model.schema.v1.json', schema: { $ref: 'stc-schema://schemas/model.schema.v1.json' } };
  writeFileSync(join(user, 'settings.json'), JSON.stringify({ 'json.schemas': [old] }));

  await runTests({
    version: VSCODE_VERSION,
    extensionDevelopmentPath: pkg,
    extensionTestsPath: join(pkg, 'dist-integration/suite.cjs'),
    extensionTestsEnv: { STC_EXTENSION_TEST: '1' },
    // No --disable-extensions: it also disables the built-in JSON language features the #185 test needs; the
    // extensions dir is the isolated .vscode-test/extensions, so only built-ins load.
    launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
  });
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
