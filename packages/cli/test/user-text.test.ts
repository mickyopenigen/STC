// Text a user can read never points at STC's own decisions, issues, phases or spec sections: they mean nothing outside this repo.
// It scans every string, template and JSX text in packages/*/src (help, messages, hints, CODES, UI, DDL comments),
// and every string in the schemas and the extension manifest. Code comments and `$comment` may keep their references.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url));
const REFERENCE = /\bD\d+[a-z]?\b|(?<![&\w])#\d+\b|\bQ\d+\b|\bP[0-4][ab]?\b|\b(?:Decision|Risk) \d|\bMike\b|\bSPEC\b|\bARCHITECTURE\b|§|Additive: |Servitor/;

const files = readdirSync(PACKAGES).flatMap((pkg) => [
  ...readdirSync(join(PACKAGES, pkg, 'src'), { recursive: true, encoding: 'utf8' }).map((f) => join(pkg, 'src', f)),
  ...(pkg === 'vscode' ? [join(pkg, 'package.json')] : []),
]);

function sourceTexts(file: string, text: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n) || ts.isJsxText(n)) out.push(n.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return out;
}

function jsonTexts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => (k === '$comment' ? [] : jsonTexts(v)));
}

it('finds references in strings, not in comments', () => {
  const found = sourceTexts('x.tsx', "// D1\nconst a = 'one (D2)'; const b = `${a} #3 ${a} P2`; const c = <b title=\"D4\">D5{/* D6 */}</b>;").filter((t) => REFERENCE.test(t));
  expect(found.sort()).toEqual([' #3 ', ' P2', 'D4', 'D5', 'one (D2)']);
  expect(jsonTexts({ $comment: 'D1', a: [{ description: 'D2' }] })).toEqual(['D2']);
});

it('user-facing text has no internal references', () => {
  const found = files
    .filter((f) => /\.(tsx?|json)$/.test(f))
    .flatMap((f) => {
      const text = readFileSync(join(PACKAGES, f), 'utf8');
      return (f.endsWith('.json') ? jsonTexts(JSON.parse(text)) : sourceTexts(f, text)).filter((t) => REFERENCE.test(t)).map((t) => `${f}: ${t}`);
    });
  expect(found).toEqual([]);
});
