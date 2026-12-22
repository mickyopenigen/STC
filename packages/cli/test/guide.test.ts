// Keeps docs/guide true: runs every command it prints, and checks its links, wording and generated pages.
//
// In a page, an invisible comment sets the scene for the ```console blocks that follow it:
//   <!-- run: sample -->      start in a fresh copy of examples/retail-lending/models (what "Open the Sample" gives)
//   <!-- run: empty -->       start in a fresh empty folder
//   <!-- file: ops.json -->   the next code block is written to that file
// Each `$ stc …`, `$ cat …` or `$ cp …` line runs, and the lines below it must be its exact output.
// STC_UPDATE_GOLDEN=1 rewrites the outputs in the pages; review the diff.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { referencePages } from '../../../tools/guide-reference.mjs';
import { createNodeHost, runCli } from '../src/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GUIDE = join(ROOT, 'docs/guide');
const SAMPLE = join(ROOT, 'examples/retail-lending/models');
const UPDATE = process.env.STC_UPDATE_GOLDEN === '1';

const pages = readdirSync(GUIDE, { recursive: true, encoding: 'utf8' })
  .map((p) => p.replaceAll('\\', '/'))
  .filter((p) => p.endsWith('.md'))
  .sort();
const read = (page: string): string => readFileSync(join(GUIDE, page), 'utf8').replaceAll('\r\n', '\n');
const isReference = (page: string): boolean => page.startsWith('reference/');

const scratch: string[] = [];
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));

function freshDir(scene: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'stc-guide-'));
  scratch.push(dir);
  if (scene === 'sample') cpSync(SAMPLE, dir, { recursive: true });
  else if (scene !== 'empty') throw new Error(`unknown scene ${scene}`);
  return dir;
}

/** Splits a command line the way a shell would: spaces separate, quotes group. */
const argv = (line: string): string[] => [...line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map((m) => m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));

async function run(dir: string, line: string): Promise<string> {
  const [cmd, ...args] = argv(line);
  if (cmd === 'stc') {
    const r = await runCli(args, createNodeHost(dir));
    return r.stdout + r.stderr;
  }
  if (cmd === 'cat') return readFileSync(join(dir, args[0]!), 'utf8');
  if (cmd === 'cp') {
    cpSync(join(dir, args[0]!), join(dir, args[1]!));
    return '';
  }
  throw new Error(`the guide test cannot run "${line}"`);
}

/** The page with every console block's output replaced by what the commands really print. */
async function execute(text: string): Promise<string> {
  let dir: string | undefined;
  let file: string | undefined;
  const out: string[] = [];
  const parts = text.split(/(^<!-- (?:run|file): .* -->$|^```\w+\n[\s\S]*?^```$)/m);
  for (const part of parts) {
    const note = /^<!-- (run|file): (.*) -->$/.exec(part);
    const block = /^```(\w+)\n([\s\S]*)^```$/m.exec(part);
    if (note?.[1] === 'run') dir = freshDir(note[2]!);
    else if (note) file = note[2];
    else if (part.startsWith('```') && block) {
      if (block[1] === 'json') JSON.parse(block[2]!);
      if (file !== undefined) {
        mkdirSync(dirname(join(dir!, file)), { recursive: true });
        writeFileSync(join(dir!, file), block[2]!);
        file = undefined;
      } else if (block[1] === 'console') {
        const lines = ['```console'];
        for (const line of block[2]!.split('\n').filter((l) => l.startsWith('$ '))) {
          const output = (await run(dir!, line.slice(2))).trimEnd();
          lines.push(line, ...(output ? [output] : []));
        }
        out.push([...lines, '```'].join('\n'));
        continue;
      }
    }
    out.push(part);
  }
  return out.join('');
}

/** GitHub's heading anchors. */
function anchors(text: string): Set<string> {
  const seen = new Set<string>();
  for (const [, heading] of text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/^#+ (.+)$/gm)) {
    const slug = heading!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    if (seen.has(slug)) throw new Error(`two headings have the anchor #${slug}`);
    seen.add(slug);
  }
  return seen;
}

describe.each(pages)('guide page %s', (page) => {
  it('prints what its commands really print', async () => {
    const text = read(page);
    const actual = await execute(text);
    if (UPDATE && actual !== text) writeFileSync(join(GUIDE, page), actual);
    else expect(actual).toBe(text);
  });

  it('has working links and unique anchors', () => {
    const text = read(page);
    anchors(text);
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target!)) continue;
      const [path, anchor] = target!.split('#') as [string, string?];
      const to = path ? posix.normalize(posix.join(posix.dirname(page), path)) : page;
      expect(pages, `${target} in ${page}`).toContain(to);
      if (anchor) expect(anchors(read(to)), `${target} in ${page}`).toContain(anchor);
    }
  });

  it('has no internal references', () => {
    expect(read(page)).not.toMatch(/\bD\d+\b|\(#\d+|\bissue #|\bMike\b|\bDecision \d|Servitor|Cogitator|Noosphere/);
  });
});

it('the index links to every page', () => {
  const index = read('README.md');
  expect(pages.filter((p) => p !== 'README.md' && !index.includes(`](${p})`))).toEqual([]);
});

it('the generated reference pages are current (node tools/guide-reference.mjs)', () => {
  const generated = referencePages() as Record<string, string>;
  expect(pages.filter(isReference).sort()).toEqual(Object.keys(generated).map((n) => `reference/${n}`).sort());
  for (const [name, text] of Object.entries(generated)) expect(read(`reference/${name}`), name).toBe(text);
});
