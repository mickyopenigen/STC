import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ModelDoc } from '@stc/schema';
import { App } from '../src/App.js';
import { Canvas, useStable } from '../src/components/Canvas.js';
import type { CanvasToHost, HostToCanvas, StateMessage } from '../src/protocol.js';
import { VIEW_LAYERS } from '../src/view/graph.js';
import { exampleModel, exampleModels, exampleRegistry } from './examples.js';

afterEach(cleanup);

// React Flow keeps nodes visibility:hidden until measured, which jsdom never does, so accessible-name
// queries see nothing; match on the aria-label attribute instead.
function byLabel(role: string, label: string): HTMLElement {
  const tag = role === 'button' ? 'button' : `[role="${role}"]`;
  const el = [...document.querySelectorAll<HTMLElement>(tag)].find((e) => e.getAttribute('aria-label') === label);
  if (!el) throw new Error(`no ${role} labelled ${label}`);
  return el;
}

const stateFor = (doc: ModelDoc | null, extra: Partial<StateMessage> = {}): StateMessage => ({
  type: 'state',
  version: 1,
  doc,
  diagnostics: [],
  registry: exampleRegistry,
  physicalStale: false,
  ...extra,
});

function fakeHost() {
  const posted: CanvasToHost[] = [];
  return { posted, host: { post: (m: CanvasToHost) => void posted.push(m) } };
}

describe('Canvas renders every example model', () => {
  it.each(exampleModels)('%s in every layer without errors', (_, doc) => {
    const errors = vi.spyOn(console, 'error');
    for (const layer of VIEW_LAYERS) {
      const { unmount, container } = render(<Canvas state={stateFor(doc)} layer={layer} onLayerChange={() => {}} host={fakeHost().host} />);
      const expected = layer === 'physical' ? doc.physical.map((t) => t.name) : doc.objects.filter((o) => (o.layers as string[]).includes(layer)).map((o) => o.name);
      for (const name of expected) expect(container.textContent).toContain(name);
      unmount();
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe('Canvas', () => {
  it('logical nodes show key icons, types and VVL badges', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.vvls = [{ id: 'vvl_country', name: 'Country', values: [{ code: 'GB' }] }];
    doc.objects[0]!.attributes.find((a) => a.id === 'att_country')!.vvlRef = 'vvl_country';
    render(<Canvas state={stateFor(doc)} layer="logical" onLayerChange={() => {}} host={fakeHost().host} />);
    expect(document.querySelectorAll('svg[role="img"][aria-label="primary key"]').length).toBeGreaterThan(0);
    expect(screen.getByText('string(12)')).toBeTruthy();
    expect(screen.getByTitle('Allowed values (Country): GB')).toBeTruthy();
  });

  it('primary, alternate and foreign keys have their own labelled shapes, and a key that is both shows both', () => {
    const doc = structuredClone(exampleModel('customer'));
    const [a, b, c] = doc.objects[0]!.attributes;
    Object.assign(a!, { keyRole: 'primary', fkOf: { relationship: doc.relationships[0]!.id } });
    Object.assign(b!, { keyRole: 'alternate', fkOf: undefined });
    Object.assign(c!, { keyRole: undefined, fkOf: { relationship: doc.relationships[0]!.id } });
    const { unmount } = render(<Canvas state={stateFor(doc)} layer="logical" onLayerChange={() => {}} host={fakeHost().host} />);
    const icons = (row: Element | null | undefined) => [...row!.querySelectorAll('.stc-row-key svg')];
    const labels = (row: Element | null | undefined) => icons(row).map((i) => i.getAttribute('aria-label'));
    const attr = (id: string) => document.querySelector(`[data-attr="${id}"]`);
    expect([a, b, c].map((x) => labels(attr(x!.id)))).toEqual([['primary key', 'foreign key'], ['alternate key'], ['foreign key']]);
    const shapes = [...icons(attr(a!.id)), ...icons(attr(b!.id))].map((i) => i.innerHTML.replace(/<title>.*<\/title>/, ''));
    expect(new Set(shapes).size).toBe(3);
    unmount();

    const t = doc.physical.find((x) => x.foreignKeys?.length)!;
    t.primaryKey = [...t.foreignKeys![0]!.columns];
    render(<Canvas state={stateFor(doc)} layer="physical" onLayerChange={() => {}} host={fakeHost().host} />);
    const table = [...document.querySelectorAll('[role="group"]')].find((e) => e.getAttribute('aria-label') === `Table ${t.name} (read-only)`)!;
    const at = t.columns.findIndex((x) => x.id === t.primaryKey![0]);
    expect(labels(table.querySelectorAll('.stc-rows > li')[at])).toEqual(['primary key', 'foreign key']);
  });

  it('layer toggle is a labelled radio group that reports the chosen layer', () => {
    const onLayerChange = vi.fn();
    render(<Canvas state={stateFor(exampleModel('customer'))} layer="logical" onLayerChange={onLayerChange} host={fakeHost().host} />);
    expect((screen.getByRole('radio', { name: 'Logical' }) as HTMLInputElement).checked).toBe(true);
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.closest('label')!.title).toBeTruthy();
      expect(radio.getAttribute('aria-description')).toBe(radio.closest('label')!.title);
    }
    fireEvent.click(screen.getByRole('radio', { name: 'Physical' }));
    expect(onLayerChange).toHaveBeenCalledWith('physical');
  });

  it('a physical table names its pattern only when it is not the default 1:1 (#206)', () => {
    const doc = exampleModel('customer');
    render(<Canvas state={stateFor(doc)} layer="physical" onLayerChange={() => {}} host={fakeHost().host} />);
    const chip = (t: string) => document.querySelector(`[aria-label="Table ${t} (read-only)"] .stc-node-header .stc-chip`)?.textContent;
    for (const t of doc.physical) expect(document.querySelector(`[aria-label="Table ${t.name} (read-only)"]`)).toBeTruthy();
    for (const t of doc.physical) expect(chip(t.name)).toBe(t.generatedBy.pattern === '1:1' ? undefined : t.generatedBy.pattern);
    expect(new Set(doc.physical.map((t) => t.generatedBy.pattern))).toContain('1:1');
    expect(new Set(doc.physical.map((t) => t.generatedBy.pattern)).size).toBeGreaterThan(1);
  });

  it('shows the problems instead of a diagram when the document is invalid', () => {
    const diagnostics = [{ code: 'JSON_PARSE' as const, severity: 'error' as const, path: '', objectId: null, message: 'Unexpected token' }];
    render(<Canvas state={stateFor(null, { diagnostics })} layer="logical" onLayerChange={() => {}} host={fakeHost().host} />);
    expect(screen.getByRole('alert').textContent).toContain('Unexpected token');
  });

  it('warns when the physical layer is stale', () => {
    const diagnostics = [{ code: 'VVL_UNKNOWN' as const, severity: 'error' as const, path: '/objects/0', objectId: null, message: 'x' }];
    render(<Canvas state={stateFor(exampleModel('customer'), { physicalStale: true, diagnostics })} layer="physical" onLayerChange={() => {}} host={fakeHost().host} />);
    expect(screen.getByRole('status').textContent).toContain('STC: Physicalize');
    // Banner and Problems drawer float over the canvas (theme.css .stc-overlays) instead of pushing it down (#119).
    expect(screen.getByRole('status').parentElement!.matches('.stc-body > .stc-overlays')).toBe(true);
    expect(document.querySelector('.stc-body > .stc-overlays > details.stc-problems')).not.toBeNull();
  });
});

describe('physical layer', () => {
  it('explains what drives a column and posts goToSource for it', () => {
    const { host, posted } = fakeHost();
    render(<Canvas state={stateFor(exampleModel('customer'))} layer="physical" onLayerChange={() => {}} host={host} />);
    fireEvent.focusIn(screen.getByText('customer_number').closest('li')!);
    const note = byLabel('note', 'What drives customer.customer_number');
    expect(note.textContent).toContain('scd2');
    fireEvent.click(byLabel('button', 'Go to source: Customer › Customer number'));
    expect(posted).toEqual([{ type: 'goToSource', location: { file: 'model', modelId: 'customer', id: 'att_customer_number', path: '/objects/1/attributes/0' } }]);
  });

  it('links a registry-link bridge to its registry source', () => {
    const { host, posted } = fakeHost();
    render(<Canvas state={stateFor(exampleModel('customer'))} layer="physical" onLayerChange={() => {}} host={host} />);
    fireEvent.mouseEnter(screen.getByText('holds', { exact: false, selector: '.stc-node-header' }));
    fireEvent.click(byLabel('button', 'Go to source: holds'));
    expect(posted[0]).toMatchObject({ type: 'goToSource', location: { file: 'registry', id: 'lnk_holds' } });
  });

  // P1 acceptance: no canvas path can modify a physical object (D23).
  it('emits no op for any attempted edit of a physical element', () => {
    const { host, posted } = fakeHost();
    const { container } = render(<Canvas state={stateFor(exampleModel('customer'))} layer="physical" onLayerChange={() => {}} host={host} />);
    const tables = [...container.querySelectorAll('.react-flow__node')];
    expect(tables.length).toBe(4);
    // Tables can be moved (D65: a diagram position, layout.test.ts), but nothing here edits them.
    for (const el of [...tables, ...container.querySelectorAll('.react-flow__edge')]) {
      fireEvent.click(el);
      fireEvent.doubleClick(el);
      fireEvent.keyDown(el, { key: 'Delete' });
      fireEvent.keyDown(el, { key: 'Backspace' });
      fireEvent.pointerDown(el, { clientX: 0, clientY: 0 });
      fireEvent.pointerMove(el, { clientX: 200, clientY: 200 });
      fireEvent.pointerUp(el);
    }
    // Only tables realizing an object can be connected, and that compiles to logical ops (connect.test.tsx).
    for (const id of ['tbl_customer_address', 'tbl_holds']) {
      for (const h of container.querySelectorAll(`.react-flow__node[data-id="${id}"] .react-flow__handle`)) expect(h.classList.contains('connectable')).toBe(false);
    }
    expect(container.querySelector('.react-flow__edge.updatable')).toBeNull();
    expect(container.querySelector('.stc-node-physical input, .stc-node-physical [contenteditable]')).toBeNull();
    expect(posted.filter((m) => m.type === 'ops')).toEqual([]);
  });
});

describe('useStable', () => {
  it('keeps the previous object for an unchanged item, so React Flow does not re-render or re-measure it', () => {
    const a = { id: 'a', data: { name: 'A' } };
    const { result, rerender } = renderHook(({ items }) => useStable(items), { initialProps: { items: [a, { id: 'b', data: { name: 'B' } }] } });
    const changed = { id: 'b', data: { name: 'B2' } };
    rerender({ items: [{ id: 'a', data: { name: 'A' } }, changed] });
    expect(result.current[0]).toBe(a);
    expect(result.current[1]).toBe(changed);
  });
});

describe('App', () => {
  it('posts ready, then renders state and rejections from the host', () => {
    const { host, posted } = fakeHost();
    let send: (m: HostToCanvas) => void = () => {};
    render(<App host={host} subscribe={(l) => ((send = l), () => {})} />);
    expect(posted).toEqual([{ type: 'ready' }]);
    expect(screen.getByText('Waiting for the model…')).toBeTruthy();
    act(() => send(stateFor(exampleModel('product'))));
    expect(screen.getByText('Loan')).toBeTruthy();
    act(() => send({ type: 'rejected', baseVersion: 1, diagnostics: [{ code: 'JSON_PARSE', severity: 'error', path: '', objectId: null, message: 'stale' }] }));
    expect(screen.getByRole('alert').textContent).toContain('rejected');
  });

  it('switches to the landscape view when the host sends show (STC: Open Registry Landscape)', () => {
    const { host } = fakeHost();
    let send: (m: HostToCanvas) => void = () => {};
    render(<App host={host} subscribe={(l) => ((send = l), () => {})} />);
    act(() => send(stateFor(exampleModel('customer'))));
    expect(screen.getByRole('button', { name: 'Landscape' }).getAttribute('aria-pressed')).toBe('false');
    act(() => send({ type: 'show', view: 'landscape' }));
    expect(screen.getByRole('button', { name: 'Landscape' }).getAttribute('aria-pressed')).toBe('true');
  });
});
