// @vitest-environment jsdom
/// <reference lib="dom" />
// P1 acceptance criteria (briefs/P1-canvas.md), one `it` per criterion named `AC<n>`: the real canvas (`App`) wired
// to the real host `Session` over the examples, with every op batch checked against `stc apply` (test/harness.ts).
//
// Where each criterion is covered:
//   AC1 render + layer toggle ...... here; also packages/canvas/test/render.test.tsx and graph.test.ts
//   AC2 one batch == stc apply (+ physicalize, D63) here (every UI action); per-action batch shapes in packages/canvas/test/edit*.test.tsx
//   AC3 text edit -> canvas, checkout  here (host path, timed incl. the 100 ms debounce); real VS Code: test/integration
//   AC4 physical is read-only ...... here; also packages/canvas/test/render.test.tsx, edit.test.tsx (no tbl_/col_ op)
//   AC5 sub-grid drag, no change ... here (a real React Flow drag); also packages/canvas/test/layout.test.ts (moveOps)
//   AC6 undo/redo byte-identical ... here (one edit per batch); real VS Code undo stack: test/integration
//   AC7 500 objects / 10k attrs .... test/perf.test.ts (host open, sync, canvas render); panning: manual check (README)
//   AC8 Problems line ranges ....... test/session.test.ts 'diagnostic ranges'; real Problems panel: test/integration
import './dom.js';
import { readdirSync } from 'node:fs';
import { sep } from 'node:path';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { modelKind, serialize } from '@stc/core';
import type { StateMessage } from '@stc/canvas';
import type { ModelDoc } from '@stc/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { exampleText, MODELS } from './fake.js';
import { mountCanvas, stcApply } from './harness.js';

const MODEL_FILES = readdirSync(MODELS, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.model.json'))
  .map((f) => f.split(sep).join('/'))
  .sort();
const CUSTOMER = 'customer/customer.model.json';

const mounted: { cleanup(): void }[] = [];
async function mount(rel: string, text?: string) {
  const m = await mountCanvas(rel, text);
  mounted.push(m);
  return m;
}
afterEach(() => {
  mounted.splice(0).forEach((m) => m.cleanup());
  cleanup();
});

const button = (name: string) => screen.getByRole('button', { name });
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
const commit = (label: string, value: string) => {
  const el = field(label);
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};
const header = (name: string) => [...document.querySelectorAll<HTMLElement>('.stc-node-header')].find((e) => e.textContent === name)!;
const node = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
const row = (name: string) => screen.getByText(name, { selector: '.stc-row-name' }).closest('button')!;
/** Names an attribute in the row on the box, which A opens. */
const addInRow = (object: string, name: string) => {
  const box = field(`New attribute of ${object}: name`);
  fireEvent.change(box, { target: { value: name } });
  fireEvent.keyDown(box, { key: 'Enter' });
};
const lastState = (received: { type: string }[]) => received.filter((m): m is StateMessage => m.type === 'state').at(-1)!;

/** The customer example with one diagram placing both objects, serialized canonically. */
function customerWithDiagram(): string {
  const doc = JSON.parse(exampleText(CUSTOMER)) as ModelDoc;
  doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_address', x: 400, y: 0 }, { ref: 'obj_customer', x: 0, y: 0 }] }];
  return serialize(doc, modelKind);
}

/** A React Flow node drag by (dx, dy) screen pixels at zoom 1, through d3-drag's mouse events (which need `view`). */
function drag(el: HTMLElement, dx: number, dy: number) {
  const fire = (type: string, x: number, y: number) =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 100 + x, clientY: 100 + y });
      Object.defineProperty(e, 'view', { value: window });
      el.dispatchEvent(e);
    });
  fire('mousedown', 0, 0);
  fire('mousemove', dx / 2, dy / 2);
  fire('mousemove', dx, dy);
  fire('mouseup', dx, dy);
}

describe('P1 acceptance criteria (canvas + host against examples/retail-lending)', () => {
  it('finds every example model', () => {
    expect(MODEL_FILES).toEqual([CUSTOMER, 'product/product.model.json', 'reference/reference.model.json']);
  });

  it.each(MODEL_FILES)('AC1: %s renders without errors and the layer toggle switches layers', async (rel) => {
    const { received } = await mount(rel);
    const state = lastState(received);
    expect(state.doc).not.toBeNull();
    expect(state.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const counts: Record<string, number> = {};
    for (const layer of ['Conceptual', 'Physical', 'Logical']) {
      fireEvent.click(screen.getByRole('radio', { name: layer }));
      expect((screen.getByRole('radio', { name: layer }) as HTMLInputElement).checked).toBe(true);
      expect(screen.queryByRole('alert')).toBeNull();
      counts[layer] = document.querySelectorAll('.react-flow__node').length;
    }
    const doc = state.doc!;
    expect(counts.Logical).toBe(doc.objects.filter((o) => o.layers.includes('logical')).length);
    expect(counts.Conceptual).toBe(doc.objects.filter((o) => o.layers.includes('conceptual')).length);
    expect(counts.Physical).toBe(doc.physical.length);
  });

  it('AC2: every canvas action posts exactly one op batch, and the file equals `stc apply` of that batch', async () => {
    const { action, doc } = await mount(CUSTOMER);
    const original = doc.text;
    const ops = async (run: () => void) => (await action(run)).ops;

    // Add object, shortcuts (add attribute, rename), properties, physicalization.
    fireEvent.click(button('Add object'));
    expect(await ops(() => (fireEvent.change(field('New object name'), { target: { value: 'Branch' } }), fireEvent.submit(field('New object name').form!)))).toEqual([
      { op: 'addObject', name: 'Branch', layers: ['logical'] },
    ]);
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    expect(await ops(() => addInRow('Customer', 'Segment: integer'))).toEqual([{ op: 'addAttribute', objectId: 'obj_customer', name: 'Segment', logicalType: 'integer' }]);
    // The view is still moving to fit Branch, and jsdom's small window leaves Customer out until it arrives.
    await waitFor(() => expect(node('obj_customer')).not.toBeNull());
    fireEvent.keyDown(node('obj_customer'), { key: 'F2' });
    fireEvent.change(field('Rename Customer'), { target: { value: 'Client' } });
    fireEvent.submit(field('Rename Customer').form!);
    await ops(() => fireEvent.click(button('Rename the table too')));
    fireEvent.doubleClick(header('Client'));
    expect(await ops(() => commit('Grain', 'One row per client'))).toEqual([{ op: 'updateObject', id: 'obj_customer', set: { grain: 'One row per client' } }]);
    expect(await ops(() => fireEvent.change(field('Keep history'), { target: { value: '' } }))).toEqual([
      { op: 'setPhysicalization', target: 'obj_customer', physicalization: { pattern: '1:1' } },
    ]);

    // Attributes: reorder, delete, type, key, VVL.
    expect(await ops(() => fireEvent.keyDown(row('Customer number'), { key: 'ArrowDown', altKey: true }))).toEqual([
      { op: 'moveAttribute', id: 'att_customer_number', toObjectId: 'obj_customer', index: 1 },
    ]);
    fireEvent.doubleClick(header('Client'));
    await ops(() => fireEvent.click(button('Delete Email')));
    fireEvent.doubleClick(row('Birth date'));
    await ops(() => fireEvent.change(field('Type'), { target: { value: 'timestamp' } }));
    await ops(() => fireEvent.change(field('Key'), { target: { value: 'alternate' } }));
    await ops(() => fireEvent.change(field('Code list'), { target: { value: 'reference:vvl_country' } }));

    // Relationship: cardinality, optionality, physicalization params.
    fireEvent.doubleClick(header('Client'));
    fireEvent.click(button('Customer address'));
    await ops(() => fireEvent.change(field('How many Client each Address belongs to'), { target: { value: 'exactly one' } }));
    await ops(() => fireEvent.change(field('How many Address each Client has'), { target: { value: 'zero or more' } }));
    await ops(() => commit('Parameters (JSON)', '{"tableName":"client_addr"}'));

    // VVL manager: create, add a value, deprecate it.
    fireEvent.click(button('Code lists'));
    await ops(() => (fireEvent.change(field('New code list name'), { target: { value: 'Channel' } }), fireEvent.click(screen.getByText('Add code list'))));
    await ops(() => {
      fireEvent.change(field('New code for Channel'), { target: { value: 'WEB' } });
      fireEvent.click(screen.getAllByText('Add value').at(-1)!);
    });
    await ops(() => fireEvent.click(field('Deprecate WEB')));
    fireEvent.click(button('Code lists'));

    // Delete an object together with the relationship that would block it; Delete shortcut on an attribute row.
    fireEvent.doubleClick(header('Address'));
    expect(await ops(() => fireEvent.click(button('Delete object')))).toEqual([
      { op: 'removeRelationship', id: 'rel_customer_address' },
      { op: 'removeObject', id: 'obj_address' },
    ]);
    await ops(() => fireEvent.keyDown(row('Full name'), { key: 'Delete' }));

    expect(doc.edits).toBe(18);
    expect(doc.text).not.toBe(original);
  });

  it('AC2: auto-layout and a node drag on a diagram are one batch each and match `stc apply`', async () => {
    // Models have no diagram until a create-diagram op exists (#64, needs:mike); this one is a test fixture.
    const { action, sent } = await mount(CUSTOMER, customerWithDiagram());
    const layout = async () => {
      const n = sent.length;
      fireEvent.click(button('Auto-layout'));
      // ELK lays out asynchronously.
      await waitFor(() => expect(sent.length).toBeGreaterThan(n));
    };
    expect((await action(layout)).ops).toMatchObject([{ op: 'setLayout', diagramId: 'dgm_main' }]);
    expect((await action(() => drag(node('obj_customer'), 47, 61))).ops).toMatchObject([{ op: 'setLayout', diagramId: 'dgm_main' }]);
  });

  it('AC3: a text edit reaches the open canvas within 500 ms (with the debounce), and a checkout reloads cleanly', async () => {
    const { doc, external, received } = await mount(CUSTOMER);
    const renamed = JSON.parse(exampleText(CUSTOMER)) as ModelDoc;
    renamed.objects.find((o) => o.id === 'obj_customer')!.name = 'Client';
    const edited = serialize(renamed, modelKind);
    const DEBOUNCE_MS = 100; // src/extension.ts
    const t = performance.now();
    await external(() => doc.set(edited));
    expect(DEBOUNCE_MS + performance.now() - t).toBeLessThan(500);
    expect(lastState(received).version).toBe(doc.version);
    expect(header('Client')).toBeDefined();

    // A checkout swaps the whole text, here to an invalid file and then to another valid branch state.
    await external(() => doc.set('{ "broken": '));
    expect(lastState(received).doc).toBeNull();
    expect(screen.getByRole('alert')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Add object' })).toBeNull();
    await external(() => doc.set(exampleText(CUSTOMER)));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(header('Customer')).toBeDefined();
    expect(lastState(received).version).toBe(doc.version);
  });

  it('AC4: no canvas path modifies a physical object', async () => {
    const { doc, sent, settle } = await mount(CUSTOMER);
    const before = doc.text;
    fireEvent.click(screen.getByRole('radio', { name: 'Physical' }));
    const tables = [...document.querySelectorAll<HTMLElement>('.react-flow__node')];
    expect(tables.map((t) => t.dataset.id).every((id) => id?.startsWith('tbl_'))).toBe(true);
    for (const el of [...tables, ...document.querySelectorAll<HTMLElement>('.react-flow__edge, .stc-row, [data-attr]')]) {
      fireEvent.click(el);
      fireEvent.doubleClick(el);
      for (const key of ['Delete', 'Backspace', 'F2', 'a']) fireEvent.keyDown(el, { key });
      drag(el, 200, 200);
    }
    await settle();
    expect(screen.queryByRole('complementary')).toBeNull();
    // Moving a table saves where its box is (#313: in a new diagram, without asking) and nothing else.
    const ops = sent.flatMap((m) => (m.type === 'ops' ? m.ops : []));
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.filter((op) => op.op !== 'addDiagram' && op.op !== 'setLayout')).toEqual([]);
    const [now, was] = [JSON.parse(doc.text), JSON.parse(before)];
    expect(now.diagrams.map((d: { name: string }) => d.name)).toEqual(['Main']);
    expect({ ...now, diagrams: was.diagrams }).toEqual(was);
  });

  it('AC5: dragging a node by less than the grid size produces no file change', async () => {
    const text = customerWithDiagram();
    const { doc, sent, settle } = await mount(CUSTOMER, text);
    drag(node('obj_customer'), 7, -9);
    await settle();
    expect(sent.filter((m) => m.type === 'ops')).toEqual([]);
    expect(doc.text).toBe(text);
    // Even if a sub-grid move were sent, apply snaps it (normalize-on-apply): neither host nor CLI changes the file.
    const subGrid = [{ op: 'setLayout', diagramId: 'dgm_main', nodes: [{ ref: 'obj_address', x: 409, y: 3 }, { ref: 'obj_customer', x: -7, y: 9 }] }];
    expect(await stcApply(CUSTOMER, text, subGrid)).toEqual({ exitCode: 0, text });
  });

  it('AC6: undo and redo restore byte-identical files, one step per batch', async () => {
    const { action, doc, external, received } = await mount(CUSTOMER);
    const snapshots = [doc.text];
    fireEvent.click(button('Add object'));
    await action(() => (fireEvent.change(field('New object name'), { target: { value: 'Branch' } }), fireEvent.submit(field('New object name').form!)));
    snapshots.push(doc.text);
    fireEvent.doubleClick(header('Address'));
    await action(() => fireEvent.click(button('Delete object')));
    snapshots.push(doc.text);
    await waitFor(() => expect(node('obj_customer')).not.toBeNull()); // as in AC2
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    await action(() => addInRow('Customer', 'Segment'));
    snapshots.push(doc.text);
    expect(doc.undoStack).toHaveLength(3);
    for (let i = snapshots.length - 2; i >= 0; i--) {
      await external(() => doc.undo());
      expect(doc.text).toBe(snapshots[i]);
      expect(lastState(received).version).toBe(doc.version);
    }
    for (let i = 1; i < snapshots.length; i++) {
      await external(() => doc.redo());
      expect(doc.text).toBe(snapshots[i]);
    }
    expect(header('Address')).toBeUndefined();
  });
});
