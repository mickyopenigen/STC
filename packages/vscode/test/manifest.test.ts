// #185: the package.json contributions a first-time user meets. Needs `pnpm --filter @stc/vscode build` first (the
// bundled schemas live in dist/schemas); `pnpm -r build && pnpm -r test` runs it in that order.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkgDir = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const { commands, menus, viewsWelcome, walkthroughs, jsonValidation } = pkg.contributes;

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

  it('offers New Model, Import and the sample in the walkthrough and the empty Explorer (#218)', () => {
    const wanted = ['stc.newModel', 'stc.importDdl', 'stc.openSample'];
    const linked = (text: string) => [...text.matchAll(/\(command:([^)]+)\)/g)].map((m) => m[1]);
    const [walkthrough] = walkthroughs;
    expect(walkthrough.title).toBe('Get started with STC');
    expect(walkthrough.steps.flatMap((s: { description: string }) => linked(s.description))).toEqual(wanted);
    expect(viewsWelcome.flatMap((v: { contents: string }) => linked(v.contents))).toEqual(wanted);
    expect(commands.map((c: { command: string }) => c.command)).toEqual(expect.arrayContaining(wanted));
    for (const s of walkthrough.steps) expect(existsSync(join(pkgDir, s.media.markdown)), s.media.markdown).toBe(true);
  });

  it('bundles the retail-lending example unchanged as the sample (#218)', () => {
    const files = (dir: string) =>
      Object.fromEntries(
        readdirSync(dir, { recursive: true, encoding: 'utf8' })
          .filter((f) => f.endsWith('.json'))
          .map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
      );
    const bundled = files(join(pkgDir, 'dist/sample'));
    expect(Object.keys(bundled)).toContain(join('product', 'product.model.json')); // the one the command opens
    expect(bundled).toEqual(files(join(pkgDir, '../../examples/retail-lending/models')));
  });
});
