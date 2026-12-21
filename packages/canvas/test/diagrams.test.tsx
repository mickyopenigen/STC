// New diagram, Rename diagram, and the offer to create a first diagram when a model has none (#74).
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, modelKind, serialize } from '@stc/core';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import { buildGraph } from '../src/view/graph.js';
import { autoLayoutNodes } from '../src/view/layout.js';
import { exampleModel } from './examples.js';

afterEach(cleanup);

/** A fake host that applies each batch with core and sends the new state back, as packages/vscode does. */
function setup(initial: ModelDoc) {
  const posted: ModelOp[][] = [];
  let doc = initial;
  let version = 1;
  const view = render(<div />);
  const show = () => {
    const state: StateMessage = { type: 'state', version, doc, diagnostics: [], physicalStale: false };
    view.rerender(<Canvas state={state} layer="logical" onLayerChange={() => {}} host={{ post }} />);
  };
  function post(m: CanvasToHost) {
    if (m.type !== 'ops') return;
    posted.push(m.ops);
    const r = applyText('model', serialize(doc, modelKind), m.ops);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    doc = JSON.parse(r.text) as ModelDoc;
    version++;
    // The host answers asynchronously; re-render outside the posting handler.
    queueMicrotask(() => act(show));
  }
  show();
  const node = (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const nameInput = () => screen.getByLabelText('New diagram name') as HTMLInputElement;
  const create = async (name?: string) => {
    if (name !== undefined) fireEvent.change(nameInput(), { target: { value: name } });
    fireEvent.submit(nameInput().form!);
    await act(async () => {});
  };
  return { posted, doc: () => doc, node, nameInput, create };
}

// A React Flow drag: mousedown, moves, mouseup on the node. d3-drag swallows the next click until a timer runs.
async function drag(el: HTMLElement, dx: number, dy: number) {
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
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** Where a node is drawn, from React Flow's transform. */
function at(el: HTMLElement) {
  // jsdom shortens translate(Xpx, 0px) to translate(Xpx).
  const m = /translate\((-?[\d.]+)px(?:, ?(-?[\d.]+)px)?\)/.exec(el.style.transform)!;
  return { x: Number(m[1]), y: Number(m[2] ?? 0) };
}

// A click on a node: mousedown and mouseup with no move, as Mike's report (#140).
async function click(el: HTMLElement) {
  await drag(el, 0, 0);
  fireEvent.click(el);
}

const picker = () => screen.getByLabelText('Diagram') as HTMLSelectElement;

describe('a model without a diagram', () => {
  it('auto-layout offers a new diagram seeded with the layout, then shows it', async () => {
    const customer = exampleModel('customer');
    expect(customer.diagrams).toEqual([]);
    const { posted, doc, nameInput, create } = setup(customer);
    fireEvent.click(screen.getByText('Auto-layout'));
    await screen.findByText(/this model has none yet/);
    expect(posted).toEqual([]);
    expect(nameInput().value).toBe('Main');
    await create();
    expect(posted).toEqual([[{ op: 'addDiagram', name: 'Main', nodes: await autoLayoutNodes([], buildGraph(customer, 'logical')) }]]);
    expect(doc().diagrams.map((d) => d.id)).toEqual(['dgm_main']);
    expect(picker().value).toBe('dgm_main');
    expect(screen.queryByLabelText('New diagram name')).toBeNull();
  });

  it('a drag offers a new diagram with the dropped position; Cancel posts nothing; a sub-grid drag offers nothing', async () => {
    const customer = exampleModel('customer');
    const { posted, node, create } = setup(customer);
    const from = buildGraph(customer, 'logical').nodes.find((n) => n.id === 'obj_customer')!.position;
    await drag(node('obj_customer'), 9, -9);
    expect(screen.queryByLabelText('New diagram name')).toBeNull();
    await drag(node('obj_customer'), 47, 61);
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByLabelText('New diagram name')).toBeNull();
    await drag(node('obj_customer'), 47, 61);
    await create('Overview');
    expect(posted).toHaveLength(1);
    const [op] = posted[0]!;
    expect(op).toMatchObject({ op: 'addDiagram', name: 'Overview' });
    // React Flow measures the drag from its start threshold, so only check that the node moved down-right on the grid.
    const moved = op!.op === 'addDiagram' ? op.nodes!.find((n) => n.ref === 'obj_customer')! : { x: 0, y: 0 };
    expect(moved.x > from.x && moved.y > from.y && moved.x % 20 === 0 && moved.y % 20 === 0).toBe(true);
    expect(picker().value).toBe('dgm_overview');
  });
});

describe('unsaved and saved moves stay put (#140)', () => {
  it('without a diagram: a move survives a click and a sub-grid drag of another node, and is what gets saved', async () => {
    const { posted, node, create } = setup(exampleModel('customer'));
    const before = at(node('obj_address'));
    await drag(node('obj_address'), 300, 0);
    const moved = at(node('obj_address'));
    expect(moved.x).toBeGreaterThan(before.x);
    await click(node('obj_customer'));
    expect(at(node('obj_address'))).toEqual(moved);
    await drag(node('obj_customer'), 9, -9);
    expect(at(node('obj_address'))).toEqual(moved);
    await create();
    expect(posted[0]![0]).toMatchObject({ op: 'addDiagram', nodes: expect.arrayContaining([{ ref: 'obj_address', ...moved }]) });
    expect(at(node('obj_address'))).toEqual(moved);
  });

  it('with a diagram: a saved move survives a click on another node', async () => {
    const { node } = setup({ ...structuredClone(exampleModel('customer')), diagrams: [{ id: 'dgm_main', name: 'Main', nodes: [] }] });
    await drag(node('obj_address'), 300, 0);
    await act(async () => {});
    const moved = at(node('obj_address'));
    await click(node('obj_customer'));
    await drag(node('obj_customer'), 9, -9);
    expect(at(node('obj_address'))).toEqual(moved);
  });

  it('Auto-layout without a diagram shows its positions straight away; Cancel puts the nodes back', async () => {
    const customer = exampleModel('customer');
    const { node } = setup(customer);
    const before = buildGraph(customer, 'logical').nodes.map((n) => ({ ref: n.id, ...n.position }));
    fireEvent.click(screen.getByText('Auto-layout'));
    await screen.findByText('Cancel');
    for (const n of await autoLayoutNodes([], buildGraph(customer, 'logical'))) expect(at(node(n.ref))).toEqual({ x: n.x, y: n.y });
    fireEvent.click(screen.getByText('Cancel'));
    for (const n of before) expect(at(node(n.ref))).toEqual({ x: n.x, y: n.y });
  });
});

describe('diagram actions', () => {
  const withDiagram = (): ModelDoc => ({
    ...structuredClone(exampleModel('customer')),
    diagrams: [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }] }],
  });

  it('New diagram copies the shown positions and switches to it, even when the name collides', async () => {
    const start = withDiagram();
    const { posted, doc, create, nameInput } = setup(start);
    fireEvent.click(screen.getByText('New diagram'));
    expect(nameInput().value).toBe('Diagram 2');
    await create('Main');
    const graph = buildGraph(start, 'logical', { diagramId: 'dgm_main' });
    expect(posted).toEqual([[{ op: 'addDiagram', name: 'Main', nodes: graph.nodes.map((n) => ({ ref: n.id, ...n.position })).sort((a, b) => (a.ref < b.ref ? -1 : 1)) }]]);
    const added = doc().diagrams[1]!;
    expect(added.id).not.toBe('dgm_main');
    expect(picker().value).toBe(added.id);
  });

  it('Rename diagram posts updateDiagram; an unchanged name posts nothing', async () => {
    const { posted, doc } = setup(withDiagram());
    fireEvent.click(screen.getByText('Rename diagram'));
    const input = screen.getByLabelText('Rename diagram Main') as HTMLInputElement;
    fireEvent.submit(input.form!);
    expect(posted).toEqual([]);
    fireEvent.click(screen.getByText('Rename diagram'));
    fireEvent.change(screen.getByLabelText('Rename diagram Main'), { target: { value: 'Overview' } });
    fireEvent.submit((screen.getByLabelText('Rename diagram Main') as HTMLInputElement).form!);
    await act(async () => {});
    expect(posted).toEqual([[{ op: 'updateDiagram', id: 'dgm_main', set: { name: 'Overview' } }]]);
    expect(doc().diagrams[0]!.name).toBe('Overview');
    expect(picker().selectedOptions[0]!.text).toBe('Overview');
  });
});
