// #308: attributes are added, typed and reordered on the box itself.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, modelKind, serialize } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

/** The canvas over a host that answers only when told to, as the extension answers after its debounce. */
function setup(doc: ModelDoc = exampleModel('customer'), layer: ViewLayer = 'logical', extra: Partial<StateMessage> = {}) {
  const posted: CanvasToHost[] = [];
  const host = { post: (m: CanvasToHost) => void posted.push(m) };
  let state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false, ...extra };
  const ui = (rejected?: Parameters<typeof Canvas>[0]['rejected']) => <Canvas state={state} layer={layer} onLayerChange={() => {}} host={host} {...(rejected ? { rejected } : {})} />;
  const view = render(ui());
  const batches = () => posted.flatMap((m) => (m.type === 'ops' ? [m] : []));
  return {
    ...view,
    batches,
    node: (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!,
    row: (id: string) => view.container.querySelector<HTMLElement>(`[data-attr="${id}"]`)!,
    names: () => [...view.container.querySelectorAll('[data-id="obj_customer"] .stc-row-name')].map((e) => e.textContent),
    /** Applies the last posted batch as the host does and sends the new state. */
    answer: async () => {
      const batch = batches().at(-1)!;
      expect(batch.baseVersion).toBe(state.version);
      const r = applyText('model', serialize(state.doc!, modelKind), batch.ops);
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      state = { ...state, version: state.version + 1, doc: JSON.parse(r.text) as ModelDoc };
      await act(async () => view.rerender(ui()));
      return state.doc!;
    },
    refuse: () => act(async () => view.rerender(ui([{ code: 'X', severity: 'error', path: '', message: 'no' }]))),
  };
}

const box = (object = 'Customer') => screen.getByLabelText(`New attribute of ${object}: name`) as HTMLTextAreaElement;
const isOpen = () => screen.queryByLabelText(/^New attribute of .*: name$/) !== null;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const enter = () => fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
const customer = (doc: ModelDoc) => doc.objects.find((o) => o.id === 'obj_customer')!;

describe('the row for a new attribute', () => {
  it('Add object puts the cursor in the first row of the new box', async () => {
    const { answer } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    const input = screen.getByLabelText('New object name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Loan' } });
    fireEvent.submit(input.form!);
    await answer();
    expect(document.activeElement).toBe(box('Loan'));
  });

  it('A opens it; name, type and Enter add one attribute with the id of its real name, and the next row is ready (#272)', async () => {
    const { node, batches, answer } = setup();
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    expect(batches()).toEqual([]);
    expect(document.activeElement).toBe(box());
    type('Risk score');
    const select = screen.getByLabelText('New attribute of Customer: type');
    select.focus();
    fireEvent.change(select, { target: { value: 'integer' } });
    enter();
    expect(batches()).toEqual([{ type: 'ops', baseVersion: 7, ops: [{ op: 'addAttribute', objectId: 'obj_customer', name: 'Risk score', logicalType: 'integer' }] }]);
    expect(customer(await answer()).attributes.at(-1)!.id).toBe('att_risk_score');
    expect([document.activeElement, box().value]).toEqual([box(), '']);
  });

  it('takes the shorthand and several pasted lines as one batch, and keeps a line it cannot read', () => {
    const { node, batches } = setup();
    fireEvent.click(node('obj_customer').querySelector('.stc-node-add')!);
    type('Due date: money');
    enter();
    // Hidden to jsdom, which never measures the box.
    expect(screen.getByRole('alert', { hidden: true }).textContent).toMatch(/^"money" is not a type\./);
    expect([batches().length, box().value]).toEqual([0, 'Due date: money']);
    type('Due date: date\nLoan number*: string(16)');
    enter();
    expect(batches().map((b) => b.ops)).toEqual([
      [
        { op: 'addAttribute', objectId: 'obj_customer', name: 'Due date', logicalType: 'date' },
        { op: 'addAttribute', objectId: 'obj_customer', name: 'Loan number', logicalType: 'string', fields: { length: 16, keyRole: 'primary' } },
      ],
    ]);
  });

  it('Escape, Enter on an empty name, or leaving it empty closes it and adds nothing; leaving a typed name keeps it', () => {
    const { node, batches } = setup();
    const open = () => fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    open();
    type('Half');
    act(() => box().blur());
    expect(box().value).toBe('Half');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(node('obj_customer'));
    open();
    enter();
    expect(isOpen()).toBe(false);
    open();
    act(() => box().blur());
    expect(isOpen()).toBe(false);
    expect(batches()).toEqual([]);
  });

  it('keeps the canvas shortcuts out while typing, and a double-click in it opens nothing', () => {
    const { node, batches } = setup();
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    for (const key of ['a', 'Delete', 'Backspace', 'F2']) expect(fireEvent.keyDown(box(), { key }), key).toBe(true);
    fireEvent.doubleClick(box());
    expect(batches()).toEqual([]);
    expect(screen.queryByLabelText('Rename Customer')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Properties' })).toBeNull();
  });

  it('keeps focus and typed text when the host answers, and a quick second add waits for that answer', async () => {
    const { node, batches, answer } = setup();
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    type('One');
    enter();
    type('Two');
    enter();
    type('Thr');
    const field = box();
    expect(batches()).toHaveLength(1);
    await answer();
    expect([document.activeElement, box(), box().value]).toEqual([field, field, 'Thr']);
    expect(batches()).toHaveLength(2);
    expect(customer(await answer()).attributes.slice(-2).map((a) => a.id)).toEqual(['att_one', 'att_two']);
  });

  it('gives the text back when the host refuses it', async () => {
    const { node, refuse } = setup();
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    type('Risk score: integer');
    enter();
    expect(box().value).toBe('');
    await refuse();
    expect(box().value).toBe('Risk score: integer');
  });
});

describe('moving an attribute', () => {
  const ROW = 20;
  /** jsdom has no layout, pointer capture or PointerEvent coordinates: rows are 20 px high, from y = 0. */
  const pointer = (el: Element, kind: string, y: number) => {
    const e = new MouseEvent(kind, { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: y });
    act(() => void el.dispatchEvent(e));
  };
  function withLayout(s: ReturnType<typeof setup>) {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    s.node('obj_customer').querySelectorAll('.stc-rows > li').forEach((li, i) => (li.getBoundingClientRect = () => ({ top: i * ROW, height: ROW }) as DOMRect));
    return s;
  }
  const dragRow = (el: Element, from: number, to: number) => {
    pointer(el, 'pointerdown', from);
    pointer(el, 'pointermove', to);
  };

  it('a drag down or up posts one moveAttribute and no layout, and the rows follow the answer', async () => {
    const s = withLayout(setup());
    const [first, second, third] = s.names();
    const el = s.row('att_customer_number');
    dragRow(el, 10, 2 * ROW + 5); // before the third
    expect(el.classList.contains('stc-row-dragged')).toBe(true);
    expect(s.node('obj_customer').querySelectorAll('.stc-rows > li')[2]!.className).toBe('stc-drop-before');
    expect(s.batches()).toEqual([]);
    pointer(el, 'pointerup', 2 * ROW + 5);
    expect(s.batches()).toEqual([{ type: 'ops', baseVersion: 7, ops: [{ op: 'moveAttribute', id: 'att_customer_number', toObjectId: 'obj_customer', index: 1 }] }]);
    await s.answer();
    expect(s.names().slice(0, 3)).toEqual([second, first, third]);
    dragRow(el, ROW + 10, 2);
    pointer(el, 'pointerup', 2);
    expect(s.batches().at(-1)!.ops).toEqual([{ op: 'moveAttribute', id: 'att_customer_number', toObjectId: 'obj_customer', index: 0 }]);
  });

  it('a press without a drag, a drop in the same place and Escape post nothing', () => {
    const s = withLayout(setup());
    const el = s.row('att_customer_number');
    dragRow(el, 10, 12);
    pointer(el, 'pointerup', 12);
    dragRow(el, 10, ROW + 5); // before the second is where it already is
    pointer(el, 'pointerup', ROW + 5);
    dragRow(el, 10, 3 * ROW);
    fireEvent.keyDown(el, { key: 'Escape' });
    pointer(el, 'pointerup', 3 * ROW);
    expect(s.batches()).toEqual([]);
  });

  it('Alt+Down and Alt+Up move the focused row, say so, and keep the focus', async () => {
    const s = setup();
    const n = s.names().length;
    const notice = () => s.container.querySelector('.stc-notice')!.textContent;
    const el = s.row('att_customer_number');
    el.focus();
    expect(el.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
    fireEvent.keyDown(el, { key: 'ArrowUp', altKey: true });
    expect(notice()).toContain('Customer number is already first.');
    fireEvent.keyDown(el, { key: 'ArrowDown', altKey: true });
    expect(s.batches().map((b) => b.ops)).toEqual([[{ op: 'moveAttribute', id: 'att_customer_number', toObjectId: 'obj_customer', index: 1 }]]);
    expect(notice()).toContain(`Moved Customer number to place 2 of ${n}.`);
    expect(s.container.querySelector('.stc-notice')!.closest('[role="status"], [aria-live]')).not.toBeNull();
    await s.answer();
    expect(document.activeElement).toBe(s.row('att_customer_number'));
    expect(document.body.innerHTML).toContain('Alt+Up and Alt+Down');
  });
});

describe('read-only boxes', () => {
  it.each(['conceptual', 'physical'] as const)('the %s layer has no row to add and none to move', (layer) => {
    const { container, batches } = setup(undefined, layer);
    for (const n of container.querySelectorAll('.react-flow__node')) fireEvent.keyDown(n, { key: 'a' });
    expect(container.querySelector('.stc-add-row, .stc-node-add, [aria-keyshortcuts^="Alt+Arrow"]')).toBeNull();
    expect(batches()).toEqual([]);
  });

  it('nor has an object of another model', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.diagrams = [{ id: 'dgm_b', name: 'Holdings', nodes: [{ ref: 'product:obj_account', x: 600, y: 0 }] }];
    const object = exampleModel('product').objects.find((o) => o.id === 'obj_account')!;
    const { node } = setup(doc, 'logical', { ghosts: [{ ref: 'product:obj_account', object, path: '/objects/0' }] });
    const ghost = node('product:obj_account');
    fireEvent.keyDown(ghost, { key: 'a' });
    expect(ghost.querySelectorAll('.stc-row').length).toBeGreaterThan(0);
    expect(ghost.querySelector('.stc-add-row, .stc-node-add, [aria-keyshortcuts^="Alt+Arrow"]')).toBeNull();
  });
});
