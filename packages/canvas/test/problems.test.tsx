// #89: diagnostics on the canvas: badges, the Problems drawer, revealing an element and quick-fix buttons.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Diagnostic } from '@stc/core';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { problemCounts, problemTarget } from '../src/view/problems.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const doc = exampleModel('customer');
const d = (severity: Diagnostic['severity'], path: string, extra: Partial<Diagnostic> = {}): Diagnostic =>
  ({ code: severity === 'error' ? 'VVL_UNKNOWN' : 'NAMING_STYLE', severity, path, objectId: null, message: `${severity} at ${path}`, hint: `hint for ${path}`, ...extra }) as Diagnostic;

const attrError = d('error', '/objects/0/attributes/1/vvlRef', { fixes: [{ title: 'Regenerate', ops: [], physicalize: true }] });
const relWarning = d('warning', '/relationships/0/name');
const tableWarning = d('warning', '/physical/0/name');
const modelWarning = d('warning', '/settings/naming');

function setup(diagnostics: Diagnostic[], layer: ViewLayer = 'logical') {
  const posted: CanvasToHost[] = [];
  const state: StateMessage = { type: 'state', version: 7, doc, diagnostics, registry: exampleRegistry, physicalStale: false };
  const view = render(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  const drawer = () => view.container.querySelector<HTMLDetailsElement>('details.stc-problems');
  const badges = (id: string) =>
    [...view.container.querySelectorAll(`.react-flow__node[data-id="${id}"] .stc-problem-badge`)].map((b) => b.getAttribute('aria-label'));
  return { posted, drawer, badges, ...view };
}

describe('problemTarget / problemCounts', () => {
  it('maps paths to the object, attribute, relationship or table they point into, else the model', () => {
    expect(problemTarget(doc, attrError)).toEqual({ element: 'obj_address', group: 'Address', selection: { kind: 'attribute', id: 'att_line_1' } });
    expect(problemTarget(doc, relWarning)).toEqual({ element: 'rel_customer_address', group: 'Customer address', selection: { kind: 'relationship', id: 'rel_customer_address' } });
    expect(problemTarget(doc, tableWarning)).toEqual({ element: 'tbl_address', group: 'address', selection: null });
    expect(problemTarget(doc, modelWarning)).toEqual({ element: null, group: 'Model', selection: null });
    expect(problemTarget(doc, { ...modelWarning, objectId: 'obj_customer' }).element).toBe('obj_customer');
  });

  it('counts errors and warnings per node and edge id', () => {
    const counts = problemCounts(doc, [attrError, d('warning', '/objects/0'), relWarning, modelWarning]);
    expect(Object.fromEntries(counts)).toEqual({ obj_address: { errors: 1, warnings: 1 }, rel_customer_address: { errors: 0, warnings: 1 } });
  });
});

describe('canvas problems', () => {
  it('badges nodes (warnings too) and lists every diagnostic with its hint, grouped by element, model-level last', () => {
    const { drawer, badges } = setup([modelWarning, attrError, relWarning, d('warning', '/objects/1')]);
    expect(badges('obj_address')).toEqual(['1 error']);
    expect(badges('obj_customer')).toEqual(['1 warning']);
    expect(drawer()?.open).toBe(true); // errors open it
    expect([...drawer()!.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Address', 'Customer address', 'Customer', 'Model']);
    for (const x of [modelWarning, attrError, relWarning]) expect(within(drawer()!).getByText(`Fix: ${x.hint}`)).toBeTruthy();
    expect(document.querySelector('.stc-banner-error')).toBeNull(); // the drawer replaces the error banner
  });

  it('badges physical tables', () => {
    expect(setup([tableWarning], 'physical').badges('tbl_address')).toEqual(['1 warning']);
  });

  it('starts collapsed with only warnings, and shows nothing without diagnostics', () => {
    expect(setup([relWarning]).drawer()?.open).toBe(false);
    cleanup();
    expect(setup([]).drawer()).toBeNull();
  });

  it('clicking a problem selects its element and opens the properties popover at the attribute', () => {
    setup([attrError]);
    fireEvent.click(screen.getByRole('button', { name: /VVL_UNKNOWN/ }));
    const dialog = screen.getByRole('dialog', { name: 'Properties' });
    expect(dialog).toBeTruthy();
    expect(document.querySelector('.react-flow__node[data-id="obj_address"]')?.classList.contains('selected')).toBe(true);
    expect(document.querySelector('[data-attr="att_line_1"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a quick-fix button posts its ops as one batch, with physicalize when the fix asks for it', () => {
    const { posted } = setup([attrError]);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [], physicalize: true }]);
  });
});
