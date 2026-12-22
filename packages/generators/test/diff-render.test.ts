import { readFileSync } from 'node:fs';
import { diff, load, modelKind, physicalize, type Change } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { renderDiffHtml, renderDiffMarkdown, type DiffRenderInput } from '../src/index.js';

function model(rel: string): ModelDoc {
  const r = load(readFileSync(new URL(rel, import.meta.url), 'utf8'), modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
  return r.doc;
}
// The core diff fixtures: a rename, a cross-object move, VVL value adds and a deprecation, a reorder, settings and layout.
const v1 = model('../../core/test/fixtures/diff/customer/v1.model.json');
const v2 = model('../../core/test/fixtures/diff/customer/v2.model.json');
const withPhysical = (m: ModelDoc): ModelDoc => ({ ...m, physical: physicalize(m).physical });
const input = (before: ModelDoc, after: ModelDoc, includeLayout = false): DiffRenderInput => ({
  label: 'customer.model.json',
  before,
  after,
  changes: diff(before, after, modelKind, { includeLayout }),
});

describe('diff renderers', () => {
  it('matches the golden markdown and HTML for the diff fixtures (layout collapsed)', () => {
    const files = [input(v1, v2, true)];
    expectGolden(import.meta.url, 'diff/customer.md', renderDiffMarkdown(files));
    expectGolden(import.meta.url, 'diff/customer.html', renderDiffHtml(files));
  });

  it('shows generated physical changes in their own section after the logical ones', () => {
    const files = [input(withPhysical(v1), withPhysical(v2))];
    expect(files[0]!.changes.some((c) => c.section === 'physical')).toBe(true);
    const text = renderDiffMarkdown(files);
    expectGolden(import.meta.url, 'diff/customer.physical.md', text);
    expect(text.indexOf('### Physical (generated)')).toBeGreaterThan(text.indexOf('### Objects'));
    expect(text).toMatch(/^Logical: .* · physical: /m);
  });

  it('groups attribute changes under their object, with field-level before/after', () => {
    const text = renderDiffMarkdown([input(v1, v2)]);
    expect(text).toContain('| object **Postal address** (`obj_address`) | changed | `/name` | `"Address"` | `"Postal address"` |');
    expect(text).toMatch(/#### object \*\*Customer\*\* \(`obj_customer`\)[\s\S]*attribute \*\*Country\*\* \(`att_country`\) \| moved here \| `from` \| \*\*Postal address\*\*/);
    expect(text).toContain('| value `DORMANT` (Dormant) | added |');
  });

  it('collapses layout-only changes and leaves them out unless included', () => {
    expect(renderDiffMarkdown([input(v1, v2)])).not.toContain('Layout');
    expect(renderDiffMarkdown([input(v1, v2, true)])).toMatch(/<details>\n<summary>Layout: \d+ change\(s\)<\/summary>/);
  });

  it('says so when nothing changed', () => {
    expect(renderDiffMarkdown([input(v1, v1)])).toContain('Logical: no changes\n\nNo changes.');
    expect(renderDiffMarkdown([])).toBe('No changes.\n');
    expect(renderDiffHtml([input(v1, v1)])).toContain('<p>No changes.</p>');
  });

  it('escapes names and values for both formats', () => {
    const before = { ...v1, objects: v1.objects.map((o) => (o.id === 'obj_address' ? { ...o, name: 'A|B <x> `q`' } : o)) };
    const after = { ...before, objects: before.objects.map((o) => (o.id === 'obj_address' ? { ...o, description: 'has ``two`` | <b>' } : o)) };
    const files = [input(before, after)];
    const md = renderDiffMarkdown(files);
    expect(md).toContain('**A\\|B \\<x\\> \\`q\\`**');
    expect(md).toContain('```"has ``two`` \\| <b>"```');
    const html = renderDiffHtml(files);
    expect(html).toContain('<strong>A|B &lt;x&gt; `q`</strong>');
    expect(html).toContain('<ins><code>&quot;has ``two`` | &lt;b&gt;&quot;</code></ins>');
    expect(html).not.toMatch(/<b>|<script|https?:/);
  });

  it('is deterministic', () => {
    const changes: Change[] = diff(v1, v2, modelKind, { includeLayout: true });
    const files = [{ label: 'x', before: v1, after: v2, changes }];
    expect(renderDiffMarkdown(files)).toBe(renderDiffMarkdown(structuredClone(files)));
    expect(renderDiffHtml(files)).toBe(renderDiffHtml(structuredClone(files)));
  });
});
