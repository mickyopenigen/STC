// #151: "Learn more" links into the user guide: every target exists, and links show only when the host can open one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, CODES, type Diagnostic } from '@stc/core';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { App } from '../src/App.js';
import { GuideContext, type Selection } from '../src/components/context.js';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
import { GUIDE_TOPICS, guidePage, isGuideTopic, type GuideTopic } from '../src/view/guide.js';
import type { StateMessage } from '../src/protocol.js';
import { exampleModel } from './examples.js';

afterEach(cleanup);

const guide = join(import.meta.dirname, '../../../docs/guide');
/** DQ_* belong to a later phase: nothing reports them yet and tools/guide-reference.mjs leaves them out. */
const codes = (Object.keys(CODES) as Diagnostic['code'][]).filter((c) => !c.startsWith('DQ_'));

/** The anchors of a page's headings, as GitHub and VS Code's Markdown preview make them. */
const anchors = (page: string) =>
  readFileSync(join(guide, page), 'utf8')
    .replace(/^```[\s\S]*?^```/gm, '')
    .split(/\r?\n/)
    .flatMap((l) => /^#+ (.*)$/.exec(l)?.[1] ?? [])
    .map((h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'));

describe('the guide map', () => {
  it('points every topic and every problem code at a page and heading that exist', () => {
    for (const topic of [...(Object.keys(GUIDE_TOPICS) as GuideTopic[]), ...codes]) {
      const [page, anchor] = guidePage(topic).split('#') as [string, string?];
      const found = anchors(page); // throws when the page is gone
      if (anchor !== undefined) expect(found, `${topic} -> ${page}`).toContain(anchor);
    }
  });

  it('accepts only its own topics and codes, never a path, a URL or an inherited name', () => {
    expect(isGuideTopic('object.history', CODES)).toBe(true);
    expect(isGuideTopic('PHYSICAL_DRIFT', CODES)).toBe(true);
    for (const bad of ['concepts/history.md', '../../README.md', 'https://example.invalid', 'file:///etc/hosts', 'NO_SUCH_CODE', 'toString', '__proto__', '', null, undefined, 3, ['object.history']])
      expect(isGuideTopic(bad, CODES), String(bad)).toBe(false);
  });
});

function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}

describe('"Learn more" links', () => {
  // A Loan with a kind in one table and history, and a many-to-many link: every place that has a guide section shows.
  const doc = apply(exampleModel('product'), [
    { op: 'addObject', id: 'obj_mortgage', name: 'Mortgage', layers: ['logical'] },
    { op: 'updateObject', id: 'obj_mortgage', set: { supertype: 'obj_loan' } },
    { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: 'subtype.rollup', history: 'scd2' } },
    { op: 'updateRelationship', id: 'rel_account_loans', set: { cardinality: 'M:N' } },
  ]);
  const selections: Selection[] = [
    { kind: 'object', id: 'obj_loan' },
    { kind: 'attribute', id: 'att_principal' },
    { kind: 'relationship', id: 'rel_account_loans' },
  ];
  const panel = (selection: Selection) => <PropertiesPanel doc={doc} selection={selection} select={() => {}} emit={() => {}} />;
  const links = () => screen.queryAllByRole('button', { name: /^Learn more about /, hidden: true });

  it('covers every topic in the map, each link named after what it explains', () => {
    const opened: GuideTopic[] = [];
    for (const s of selections) {
      render(<GuideContext.Provider value={(t) => void opened.push(t)}>{panel(s)}</GuideContext.Provider>);
      const names = links().map((l) => l.getAttribute('aria-label'));
      expect(new Set(names).size, names.join(', ')).toBe(names.length);
      links().forEach((l) => fireEvent.click(l));
      cleanup();
    }
    expect([...opened].sort()).toEqual(Object.keys(GUIDE_TOPICS).sort());
  });

  it('are left out of the field help a screen reader reads with the control', () => {
    render(<GuideContext.Provider value={() => {}}>{panel(selections[0]!)}</GuideContext.Provider>);
    const described = document.getElementById(screen.getByLabelText('Keep history').getAttribute('aria-describedby')!)!;
    expect(described.textContent).toMatch(/^"Keep every version".*Your load fills these columns\.$/);
  });

  it('show in Problems and post the code, and are absent when the host cannot open the guide', () => {
    const diagnostics = [{ code: 'NAMING_STYLE', severity: 'warning', path: '/objects/0', objectId: 'obj_account', message: 'm' }] as Diagnostic[];
    const state: StateMessage = { type: 'state', version: 1, doc, diagnostics, physicalStale: false };
    const app = (openGuide?: (t: GuideTopic) => void) =>
      render(<App host={{ post: () => {} }} subscribe={(l) => (l(state), () => {})} {...(openGuide ? { openGuide } : {})} />);
    const opened: GuideTopic[] = [];
    app((t) => void opened.push(t));
    fireEvent.click(screen.getByRole('button', { name: 'Learn more about NAMING_STYLE', hidden: true }));
    expect(opened).toEqual(['NAMING_STYLE']);
    cleanup();
    app();
    expect(screen.getByText('NAMING_STYLE')).toBeTruthy();
    expect(links()).toEqual([]);
  });
});
