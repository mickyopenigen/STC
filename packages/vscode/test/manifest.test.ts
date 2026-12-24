// #185: the package.json contributions a first-time user meets. Needs `pnpm --filter @stc/vscode build` first (the
// bundled schemas live in dist/schemas); `pnpm -r build && pnpm -r test` runs it in that order.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkgDir = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const { commands, menus, views, viewsWelcome, walkthroughs, jsonValidation } = pkg.contributes;

const files = (dir: string, extension: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith(extension))
      .map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
  );

describe('package.json contributions (#185)', () => {
  it('offers New Model in File > New File, the Explorer right-click menu and the empty Explorer', () => {
    expect(menus['file/newFile']).toContainEqual(expect.objectContaining({ command: 'stc.newModel' }));
    expect(menus['explorer/context']).toContainEqual(expect.objectContaining({ command: 'stc.newModel', when: 'explorerResourceIsFolder' }));
    expect(viewsWelcome.find((v: { view: string }) => v.view === 'explorer').contents).toContain('(command:stc.newModel)');
  });

  it('points jsonValidation, and the stc-schema: files, at schemas bundled in dist', () => {
    for (const { url } of jsonValidation) expect(existsSync(join(pkgDir, url)), url).toBe(true);
    for (const kind of ['model', 'registry', 'dq']) {
      const file = join(pkgDir, `dist/schemas/${kind}.schema.v1.json`);
      // The $id is the $schema URL extension.ts registers for it.
      expect(JSON.parse(readFileSync(file, 'utf8')).$id).toBe(`https://schemas.stc.invalid/${kind}.schema.v1.json`);
    }
    expect(pkg.activationEvents).toContain('onFileSystem:stc-schema');
  });

  it('offers New Model, Import and the sample in the walkthrough and the empty Explorer (#218), and the guide in the walkthrough (#151)', () => {
    const wanted = ['stc.newModel', 'stc.importDdl', 'stc.openSample'];
    const linked = (text: string) => [...text.matchAll(/\(command:([^)]+)\)/g)].map((m) => m[1]);
    const [walkthrough] = walkthroughs;
    expect(walkthrough.title).toBe('Get started with STC');
    expect(walkthrough.steps.flatMap((s: { description: string }) => linked(s.description))).toEqual([...wanted, 'stc.openGuide']);
    // The same buttons with no folder open and in an empty folder (#313), where extension.ts sets the context.
    for (const view of ['explorer', 'stc.start']) expect(linked(viewsWelcome.find((v: { view: string }) => v.view === view).contents)).toEqual(wanted);
    expect(views.explorer).toEqual([expect.objectContaining({ id: 'stc.start', when: 'stc.emptyFolder' })]);
    expect(pkg.activationEvents).toContain('onStartupFinished');
    expect(commands.map((c: { command: string }) => c.command)).toEqual(expect.arrayContaining([...wanted, 'stc.openGuide']));
    for (const s of walkthrough.steps) expect(existsSync(join(pkgDir, s.media.markdown)), s.media.markdown).toBe(true);
  });

  it('bundles the retail-lending example unchanged as the sample (#218)', () => {
    const bundled = files(join(pkgDir, 'dist/sample'), '.json');
    expect(Object.keys(bundled)).toContain(join('product', 'product.model.json')); // the one the command opens
    expect(bundled).toEqual(files(join(pkgDir, '../../examples/retail-lending/models'), '.json'));
  });

  it('bundles the user guide unchanged, so "Learn more" matches the installed version (#151)', () => {
    const bundled = files(join(pkgDir, 'dist/guide'), '.md');
    expect(Object.keys(bundled)).toContain('README.md'); // the one the command opens
    expect(bundled).toEqual(files(join(pkgDir, '../../docs/guide'), '.md'));
  });
});
