import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const pkgDir = new URL('../', import.meta.url);
const dist = new URL('../dist/', import.meta.url);

describe('@stc/schema has no runtime dependencies', () => {
  it('declares none in package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', pkgDir), 'utf8'));
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(pkg[field] ?? {}, field).toEqual({});
    }
  });

  it('dist/*.js has no import or require specifiers', () => {
    const files = readdirSync(dist).filter((f) => f.endsWith('.js'));
    expect(files).toContain('validators.js');
    for (const f of files) {
      const code = readFileSync(new URL(f, dist), 'utf8');
      // Lookbehinds and the specifier charset skip quoted text, e.g. Ajv's `ucs2length.code = 'require("...")'` codegen strings.
      const specifiers = [
        ...code.matchAll(/(?<![\w$.'"])(?:require|import)\s*\(\s*["'`]([^"'`]+)/g),
        ...code.matchAll(/(?<![\w$"'])(?:from|import)\s*["']([@\w][\w@./:-]*)["']/g),
      ].map((m) => m[1]);
      expect(specifiers, f).toEqual([]);
    }
  });

  it('dist/validators.js loads from a directory with no node_modules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stc-schema-'));
    try {
      const file = join(dir, 'validators.mjs');
      copyFileSync(new URL('validators.js', dist), file);
      // Plain node, not vitest's resolver, so a stray bare import really fails.
      const script = `const m = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(m.validateOntology({ formatVersion: '1.0' }));`;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8' });
      expect(out.trim()).toBe('true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
