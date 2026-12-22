// #185: the package.json contributions a first-time user meets. Needs `pnpm --filter @stc/vscode build` first (the
// bundled schemas live in dist/schemas); `pnpm -r build && pnpm -r test` runs it in that order.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkgDir = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const { menus, viewsWelcome, jsonValidation } = pkg.contributes;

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
});
