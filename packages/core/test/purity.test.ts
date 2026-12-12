import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { modelKind, serialize, slugify } from '../src/index.js';

const pkgDir = new URL('../', import.meta.url);
const dist = new URL('../dist/', import.meta.url);

describe('@stc/core dependencies', () => {
  it('declares only @stc/schema at runtime', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', pkgDir), 'utf8'));
    expect(pkg.dependencies).toEqual({ '@stc/schema': 'workspace:*' });
    expect(pkg.peerDependencies ?? {}).toEqual({});
    expect(pkg.optionalDependencies ?? {}).toEqual({});
  });

  it('dist/ imports only relative modules and @stc/schema', () => {
    const files = readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'));
    expect(files).toContain('index.js');
    for (const f of files) {
      const code = readFileSync(new URL(f, dist), 'utf8');
      const specifiers = [...code.matchAll(/(?<![\w$.'"])(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      expect(specifiers.filter((s) => !s?.startsWith('./') && !s?.startsWith('../') && s !== '@stc/schema'), f).toEqual([]);
    }
  });
});

describe('locale independence', () => {
  it('gives the same slugs and bytes under LANG=tr_TR', () => {
    const doc = JSON.parse(readFileSync(new URL('./__golden__/model.canonical.json', import.meta.url), 'utf8'));
    const names = ['TITLE', 'İstanbul', 'ısı', 'Iİıi'];
    const script = `
      import { readFileSync } from 'node:fs';
      import { modelKind, serialize, slugify } from ${JSON.stringify(new URL('index.js', dist).href)};
      const doc = JSON.parse(readFileSync(0, 'utf8'));
      process.stdout.write(JSON.stringify([${JSON.stringify(names)}.map(slugify), serialize(doc, modelKind)]));`;
    const env = { ...process.env, LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8', LANGUAGE: 'tr' };
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify(doc), env, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual([names.map(slugify), serialize(doc, modelKind)]);
    expect(names.map(slugify)).toEqual(['title', 'istanbul', 'isi', 'iiii']);
  });
});
