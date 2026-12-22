import type { Change, ChangeEntity, ChangeKind, ChangeSection, FieldChange } from '@stc/core';

/** One file pair to render: its label (usually the path), both documents, and `diff(before, after)`. */
export interface DiffRenderInput {
  label: string;
  /** What `before` is when it isn't a file, e.g. a Git revision: shown as "against <base>". */
  base?: string;
  before: unknown;
  after: unknown;
  changes: readonly Change[];
}

/** Markdown (GitHub-flavoured) for a PR comment or a terminal, grouped by file → section → object. */
export function renderDiffMarkdown(files: readonly DiffRenderInput[]): string {
  return files.map(markdownFile).join('\n') || 'No changes.\n';
}

/** A standalone, read-only HTML page with the same grouping as the markdown: no scripts, no network requests. */
export function renderDiffHtml(files: readonly DiffRenderInput[]): string {
  const body = files.map(htmlFile).join('\n') || '<p>No changes.</p>\n';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>STC model diff</title>
<style>
body { font-family: system-ui, sans-serif; line-height: 1.4; margin: 0 auto; max-width: 64rem; padding: 0 1rem 2rem; }
table { border-collapse: collapse; margin: 0.5rem 0 1rem; width: 100%; }
th, td { border: 1px solid; padding: 0.25rem 0.5rem; text-align: left; vertical-align: top; }
td { overflow-wrap: anywhere; }
code { font-family: ui-monospace, monospace; }
</style>
</head>
<body>
${body}</body>
</html>
`;
}

// ── report model, shared by both formats ─────────────────────────────────────

/** Display text as tokens (plain, bold name, code), so names and values are escaped only when printed. */
interface Tok {
  k: 't' | 'b' | 'c';
  s: string;
}
type Rich = Tok[];
const text = (s: string): Rich => (s ? [{ k: 't', s }] : []);
const code = (s: string): Rich => [{ k: 'c', s }];

interface Row {
  item: Rich;
  change: string;
  field: string;
  before: Rich;
  after: Rich;
}
interface Group {
  title: Rich;
  rows: Row[];
}
interface Part {
  heading: string;
  note?: string;
  collapsed: boolean;
  groups: Group[];
  count: number;
}
interface FileReport {
  title: Rich;
  summary: string;
  parts: Part[];
}

const PARTS: readonly { heading: string; sections: readonly ChangeSection[]; note?: string; collapsed?: boolean }[] = [
  { heading: 'Model', sections: ['meta', 'settings', 'imports'] },
  { heading: 'Value lists', sections: ['vvls'] },
  { heading: 'Objects', sections: ['objects'] },
  { heading: 'Relationships', sections: ['relationships'] },
  { heading: 'Models', sections: ['models'] },
  { heading: 'Links', sections: ['links'] },
  { heading: 'Physical (generated)', sections: ['physical'], note: 'Generated from the logical model; review the changes above first.' },
  { heading: 'Layout', sections: ['layout'], note: 'Diagram positions only.', collapsed: true },
];

/** Child entities are grouped under their parent (`parentId`); everything else is its own group. */
const CHILD: ReadonlySet<ChangeEntity> = new Set<ChangeEntity>(['attribute', 'vvlValue', 'physicalColumn', 'diagramNode']);
const WORD: Readonly<Record<ChangeEntity, string>> = {
  model: 'model', object: 'object', attribute: 'attribute', relationship: 'relationship', vvl: 'value list', vvlValue: 'value',
  import: 'import', diagram: 'diagram', diagramNode: 'diagram node', physicalObject: 'table', physicalColumn: 'column',
  registryModel: 'model', link: 'link',
};
/** What a group (one parent item) is, by section. */
const GROUP: Readonly<Partial<Record<ChangeSection, string>>> = {
  imports: 'import', vvls: 'value list', objects: 'object', relationships: 'relationship', physical: 'table', layout: 'diagram', models: 'model', links: 'link',
};
const VERB: Readonly<Record<ChangeKind, string>> = { added: 'added', removed: 'removed', changed: 'changed', moved: 'moved here', reordered: 'reordered' };

function report(file: DiffRenderInput): FileReport {
  const names = new Names(file.before, file.after);
  const parts: Part[] = [];
  for (const p of PARTS) {
    const changes = file.changes.filter((c) => p.sections.includes(c.section));
    if (!changes.length) continue;
    const byKey = new Map<string, Change[]>();
    for (const c of changes) {
      const key = CHILD.has(c.entity) ? (c.parentId ?? '') : c.entity === 'model' ? '' : c.id;
      byKey.set(key, [...(byKey.get(key) ?? []), c]);
    }
    const groups = [...byKey.keys()].sort(cmp).map((key) => {
      const cs = byKey.get(key)!;
      const title = key === '' ? text('Model details') : names.label(key, GROUP[cs[0]!.section]);
      return { title, rows: cs.flatMap((c) => rows(c, names)) };
    });
    parts.push({ heading: p.heading, note: p.note, collapsed: p.collapsed === true, groups, count: changes.length });
  }
  const model = record(file.after)?.model ?? record(file.before)?.model;
  const name = record(model)?.name;
  const title = [...code(file.label), ...(file.base === undefined ? [] : [...text(' against '), ...code(file.base)]), ...(typeof name === 'string' ? text(` (${name})`) : [])];
  return { title, summary: summary(file.changes), parts };
}

function rows(c: Change, names: Names): Row[] {
  const item = itemLabel(c, names);
  const change = VERB[c.kind];
  const f0 = c.fields?.[0];
  if (c.kind === 'moved') {
    return [{ item, change, field: 'from', before: names.label(String(f0?.before ?? '')), after: names.label(String(f0?.after ?? '')) }];
  }
  if (c.kind === 'reordered') {
    const list = (v: unknown): Rich => (Array.isArray(v) ? v.flatMap((id, i) => [...(i ? text(', ') : []), ...names.label(String(id))]) : []);
    return [{ item, change, field: f0?.path ?? '', before: list(f0?.before), after: list(f0?.after) }];
  }
  if (c.kind !== 'changed' || !c.fields?.length) return [{ item, change, field: '', before: [], after: [] }];
  return c.fields.map((f: FieldChange, i) => ({
    item: i === 0 ? item : [],
    change: i === 0 ? change : '',
    field: f.path,
    before: value(f.before),
    after: value(f.after),
  }));
}

function itemLabel(c: Change, names: Names): Rich {
  if (c.entity === 'model') return text(c.section === 'settings' ? 'settings' : 'model');
  if (c.kind === 'reordered') return text('order');
  if (c.entity === 'vvlValue') return names.value(c.parentId ?? '', c.id);
  if (c.entity === 'diagramNode') return [...text('node '), ...names.label(c.id)];
  return names.label(c.id, WORD[c.entity]);
}

function summary(changes: readonly Change[]): string {
  const count = (cs: readonly Change[]): string => {
    const n = new Map<ChangeKind, number>();
    for (const c of cs) n.set(c.kind, (n.get(c.kind) ?? 0) + 1);
    return (['added', 'removed', 'changed', 'moved', 'reordered'] as const).filter((k) => n.has(k)).map((k) => `${n.get(k)} ${k}`).join(', ');
  };
  const logical = changes.filter((c) => c.section !== 'physical' && c.section !== 'layout');
  const physical = changes.filter((c) => c.section === 'physical');
  const layout = changes.filter((c) => c.section === 'layout');
  const out = [`Logical: ${count(logical) || 'no changes'}`];
  if (physical.length) out.push(`physical: ${count(physical)}`);
  if (layout.length) out.push(`layout: ${layout.length} change(s), collapsed`);
  return out.join(' · ');
}

/** `id` → `name` from both documents (after wins), plus VVL value labels keyed by `<vvlId>\0<code>`. */
class Names {
  private readonly byId = new Map<string, string>();
  private readonly values = new Map<string, string>();
  constructor(before: unknown, after: unknown) {
    for (const doc of [before, after]) {
      this.walk(doc);
      for (const v of arr(record(doc)?.vvls)) {
        const vvl = record(v);
        for (const x of arr(vvl?.values)) {
          const val = record(x);
          if (typeof vvl?.id === 'string' && typeof val?.code === 'string' && typeof val.label === 'string') this.values.set(`${vvl.id}\u0000${val.code}`, val.label);
        }
      }
    }
  }
  private walk(node: unknown): void {
    if (Array.isArray(node)) for (const x of node) this.walk(x);
    const r = record(node);
    if (!r) return;
    if (typeof r.id === 'string' && typeof r.name === 'string') this.byId.set(r.id, r.name);
    for (const k of Object.keys(r)) if (typeof r[k] === 'object') this.walk(r[k]);
  }
  label(id: string, word?: string): Rich {
    const name = this.byId.get(id);
    const head = text(word ? `${word} ` : '');
    return name === undefined ? [...head, ...code(id)] : [...head, { k: 'b', s: name }, ...text(' ('), ...code(id), ...text(')')];
  }
  value(vvlId: string, c: string): Rich {
    const label = this.values.get(`${vvlId}\u0000${c}`);
    return [...text('value '), ...code(c), ...(label === undefined ? [] : text(` (${label})`))];
  }
}

/** A field value as code; absent is "(none)". JSON keeps strings quoted and escapes newlines. */
function value(v: unknown): Rich {
  return v === undefined ? text('(none)') : code(JSON.stringify(v));
}

// ── markdown ─────────────────────────────────────────────────────────────────

function markdownFile(file: DiffRenderInput): string {
  const r = report(file);
  const out = [`## ${md(r.title)}`, '', r.summary, ''];
  if (!r.parts.length) out.push('No changes.', '');
  for (const p of r.parts) {
    const body: string[] = [];
    if (p.note) body.push(`_${p.note}_`, '');
    for (const g of p.groups) {
      body.push(`#### ${md(g.title)}`, '', '| Item | Change | Field | Before | After |', '| --- | --- | --- | --- | --- |');
      for (const row of g.rows) {
        const cells = [row.item, text(row.change), row.field ? code(row.field) : [], row.before, row.after];
        body.push(`| ${cells.map((x) => md(x).replace(/\|/g, '\\|')).join(' | ')} |`);
      }
      body.push('');
    }
    if (p.collapsed) out.push('<details>', `<summary>${p.heading}: ${p.count} change(s)</summary>`, '', ...body, '</details>', '');
    else out.push(`### ${p.heading}`, '', ...body);
  }
  return out.join('\n');
}

/** Markdown for tokens. Table cells then escape `|`, which GFM requires even inside code spans. */
function md(r: Rich): string {
  return r.map((x) => (x.k === 'c' ? mdCode(x.s) : x.k === 'b' ? `**${mdText(x.s)}**` : mdText(x.s))).join('');
}

function mdText(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>#&]/g, (ch) => `\\${ch}`);
}

/** A code span whose fence is longer than any backtick run inside it (CommonMark). */
function mdCode(s: string): string {
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

// ── html ─────────────────────────────────────────────────────────────────────

function htmlFile(file: DiffRenderInput): string {
  const r = report(file);
  const out = ['<section>', `<h2>${html(r.title)}</h2>`, `<p>${esc(r.summary)}</p>`];
  if (!r.parts.length) out.push('<p>No changes.</p>');
  for (const p of r.parts) {
    const body: string[] = [];
    if (p.note) body.push(`<p><em>${esc(p.note)}</em></p>`);
    for (const g of p.groups) {
      body.push(`<h4>${html(g.title)}</h4>`, '<table>', '<thead><tr><th>Item</th><th>Change</th><th>Field</th><th>Before</th><th>After</th></tr></thead>', '<tbody>');
      for (const row of g.rows) {
        const field = row.field ? `<code>${esc(row.field)}</code>` : '';
        const changed = row.change === 'changed' || row.change === '';
        const before = row.before.length ? (changed ? `<del>${html(row.before)}</del>` : html(row.before)) : '';
        const after = row.after.length ? (changed ? `<ins>${html(row.after)}</ins>` : html(row.after)) : '';
        body.push(`<tr><td>${html(row.item)}</td><td>${esc(row.change)}</td><td>${field}</td><td>${before}</td><td>${after}</td></tr>`);
      }
      body.push('</tbody>', '</table>');
    }
    if (p.collapsed) out.push('<details>', `<summary>${esc(p.heading)}: ${p.count} change(s)</summary>`, ...body, '</details>');
    else out.push(`<h3>${esc(p.heading)}</h3>`, ...body);
  }
  out.push('</section>', '');
  return out.join('\n');
}

function html(r: Rich): string {
  return r.map((x) => (x.k === 'c' ? `<code>${esc(x.s)}</code>` : x.k === 'b' ? `<strong>${esc(x.s)}</strong>` : esc(x.s))).join('');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── helpers ──────────────────────────────────────────────────────────────────

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
