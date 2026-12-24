// New diagram, Edit diagram, the first diagram of a model that has none (#74, #313), and tag filters (#109).
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, modelKind, serialize, type Diagnostic } from '@stc/core';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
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
  /** Undo of the last batch: the host shows the file as it was. */
  const undo = () => {
    doc = initial;
    version++;
    act(show);
  };
  return { posted, doc: () => doc, node, nameInput, create, undo };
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
  it('auto-layout saves the layout as Main without asking (#313), then shows it', async () => {
    const customer = exampleModel('customer');
    expect(customer.diagrams).toEqual([]);
    const { posted, doc } = setup(customer);
    fireEvent.click(screen.getByText('Auto-layout'));
    await screen.findByLabelText('Diagram');
    expect(posted).toEqual([[{ op: 'addDiagram', name: 'Main', nodes: await autoLayoutNodes([], buildGraph(customer, 'logical')) }]]);
    expect(doc().diagrams.map((d) => d.id)).toEqual(['dgm_main']);
    expect(picker().value).toBe('dgm_main');
    expect(screen.queryByLabelText('New diagram name')).toBeNull();
  });

  it('a drag saves the dropped position as Main without asking; a sub-grid drag saves nothing', async () => {
    const customer = exampleModel('customer');
    const { posted, node } = setup(customer);
    const from = buildGraph(customer, 'logical').nodes.find((n) => n.id === 'obj_customer')!.position;
    await drag(node('obj_customer'), 9, -9);
    expect(posted).toEqual([]);
    await drag(node('obj_customer'), 47, 61);
    expect(screen.queryByLabelText('New diagram name')).toBeNull();
    expect(posted).toHaveLength(1);
    const [op] = posted[0]!;
    expect(op).toMatchObject({ op: 'addDiagram', name: 'Main' });
    // React Flow measures the drag from its start threshold, so only check that the node moved down-right on the grid.
    const moved = op!.op === 'addDiagram' ? op.nodes!.find((n) => n.ref === 'obj_customer')! : { x: 0, y: 0 };
    expect(moved.x > from.x && moved.y > from.y && moved.x % 20 === 0 && moved.y % 20 === 0).toBe(true);
    expect(picker().value).toBe('dgm_main');
  });

  it('undo of that first move puts the box back, and the next move makes Main again', async () => {
    const customer = exampleModel('customer');
    const { posted, doc, node, undo } = setup(customer);
    const before = at(node('obj_address'));
    await drag(node('obj_address'), 300, 0);
    expect(at(node('obj_address')).x).toBeGreaterThan(before.x);
    undo();
    expect(doc().diagrams).toEqual([]);
    expect(at(node('obj_address'))).toEqual(before);
    await drag(node('obj_address'), 300, 0);
    expect(posted[1]).toEqual(posted[0]);
    expect(picker().value).toBe('dgm_main');
  });

  it('New diagram still asks for a name, also for the first one', async () => {
    const { posted, nameInput, create } = setup(exampleModel('customer'));
    fireEvent.click(screen.getByText('New diagram'));
    expect(nameInput().value).toBe('Main');
    expect(posted).toEqual([]);
    await create('Overview');
    expect(posted[0]![0]).toMatchObject({ op: 'addDiagram', name: 'Overview' });
    expect(picker().value).toBe('dgm_overview');
  });
});

describe('saved moves stay put (#140)', () => {
  it('without a diagram: a move survives a click and a sub-grid drag of another node', async () => {
    const { posted, node } = setup(exampleModel('customer'));
    const before = at(node('obj_address'));
    await drag(node('obj_address'), 300, 0);
    const moved = at(node('obj_address'));
    expect(moved.x).toBeGreaterThan(before.x);
    expect(posted[0]![0]).toMatchObject({ op: 'addDiagram', nodes: expect.arrayContaining([{ ref: 'obj_address', ...moved }]) });
    await click(node('obj_customer'));
    expect(at(node('obj_address'))).toEqual(moved);
    await drag(node('obj_customer'), 9, -9);
    expect(at(node('obj_address'))).toEqual(moved);
    expect(posted).toHaveLength(1);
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

  it('Edit diagram renames it with updateDiagram; an unchanged name posts nothing', async () => {
    const { posted, doc } = setup(withDiagram());
    fireEvent.click(screen.getByText('Edit diagram'));
    const input = screen.getByLabelText('Name of diagram Main') as HTMLInputElement;
    fireEvent.submit(input.form!);
    expect(posted).toEqual([]);
    fireEvent.click(screen.getByText('Edit diagram'));
    fireEvent.change(screen.getByLabelText('Name of diagram Main'), { target: { value: 'Overview' } });
    fireEvent.submit((screen.getByLabelText('Name of diagram Main') as HTMLInputElement).form!);
    await act(async () => {});
    expect(posted).toEqual([[{ op: 'updateDiagram', id: 'dgm_main', set: { name: 'Overview' } }]]);
    expect(doc().diagrams[0]!.name).toBe('Overview');
    expect(picker().selectedOptions[0]!.text).toBe('Overview');
  });
});

describe('diagrams filtered by tag (#109, D66)', () => {
  /** Customer tagged "party" (Address with `addressTags`), a Parties diagram showing "party" and a Places one showing "place". */
  const tagged = (addressTags?: string[]): ModelDoc => {
    const d = structuredClone(exampleModel('customer'));
    d.objects.find((o) => o.id === 'obj_customer')!.tags = ['party'];
    if (addressTags) d.objects.find((o) => o.id === 'obj_address')!.tags = addressTags;
    d.diagrams = [
      { id: 'dgm_parties', name: 'Parties', tags: ['party'], nodes: [{ ref: 'obj_address', x: 400, y: 0 }, { ref: 'obj_customer', x: 0, y: 0 }] },
      { id: 'dgm_places', name: 'Places', tags: ['place'], nodes: [] },
    ];
    return d;
  };
  const rel = exampleModel('customer').relationships[0]!.id;
  // React Flow keeps nodes hidden until measured, which jsdom never does, so role queries miss them.
  const stub = (name: string) => [...document.querySelectorAll<HTMLElement>('.stc-stub')].find((e) => e.textContent === name)!;
  const shown = () => [...document.querySelectorAll<HTMLElement>('.react-flow__node')].map((e) => e.dataset.id).sort();

  it('shows only tagged objects, with a stub per relationship to an object off the diagram, on every layer', () => {
    const g = buildGraph(tagged(), 'logical', { diagramId: 'dgm_parties' });
    expect(g.nodes.map((n) => n.id)).toEqual(['obj_customer']);
    expect(g.edges).toEqual([]);
    expect(g.nodes[0]!.data.stubs).toEqual([{ relationship: rel, other: 'obj_address', name: 'Address' }]);
    const p = buildGraph(tagged(), 'physical', { diagramId: 'dgm_parties' });
    // The customer-address bridge needs Address's table; the registry-link table only needs its local end (Customer's).
    expect(p.nodes.map((n) => n.id)).toEqual(['tbl_customer', 'tbl_holds']);
    expect(p.nodes[0]!.data.stubs).toEqual([{ relationship: rel, other: 'obj_address', name: 'Address' }]);
    // No filter: everything, no stubs.
    expect(buildGraph(exampleModel('customer'), 'logical').nodes.every((n) => n.data.stubs === undefined)).toBe(true);
  });

  it('a stub click switches to a diagram whose tags include the other object', async () => {
    setup(tagged(['place']));
    expect(shown()).toEqual(['obj_customer']);
    fireEvent.click(stub('Address'));
    await act(async () => {});
    expect(picker().value).toBe('dgm_places');
    expect(shown()).toEqual(['obj_address']);
  });

  it('a stub to an object no diagram shows switches to all objects', async () => {
    setup(tagged());
    fireEvent.click(stub('Address'));
    await act(async () => {});
    expect(picker().selectedOptions[0]!.text).toBe('All objects');
    expect(shown()).toEqual(['obj_address', 'obj_customer']);
    expect(screen.getByText('Showing Address among all objects: no diagram\'s tags include it.')).toBeTruthy();
  });

  it('names the tags when nothing on the layer matches', () => {
    setup(tagged());
    fireEvent.change(picker(), { target: { value: 'dgm_places' } });
    expect(screen.getByText(/^No logical objects have the tag "place"\. An object added here gets the tag "place"\./)).toBeTruthy();
  });

  it('Add object on a filtered diagram gives the new object the diagram\'s first tag, so it stays shown', async () => {
    const { posted } = setup(tagged());
    fireEvent.click(screen.getByText('Add object'));
    fireEvent.submit((screen.getByLabelText('New object name') as HTMLInputElement).form!);
    await act(async () => {});
    expect(posted).toEqual([[{ op: 'addObject', name: 'New object', layers: ['logical'], fields: { tags: ['party'] } }, expect.objectContaining({ op: 'setLayout', diagramId: 'dgm_parties' })]]);
    expect(shown()).toEqual(['obj_customer', 'obj_new_object']);
  });

  it('New diagram asks for tags (trimmed, deduped) and keeps only the positions they select', async () => {
    const d = tagged();
    d.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_address', x: 400, y: 0 }, { ref: 'obj_customer', x: 0, y: 0 }] }];
    const { posted, doc, create } = setup(d);
    fireEvent.click(screen.getByText('New diagram'));
    expect(screen.getByText(/Tags in this model: party/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Only show objects tagged/), { target: { value: ' party, party ,' } });
    await create('Parties');
    expect(posted).toEqual([[{ op: 'addDiagram', name: 'Parties', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }], tags: ['party'] }]]);
    expect(doc().diagrams[1]!.tags).toEqual(['party']);
    expect(shown()).toEqual(['obj_customer']);
  });

  it('Edit diagram changes the tag filter, and an empty filter clears it', async () => {
    const { posted, doc } = setup(tagged());
    const edit = (tags: string) => {
      fireEvent.click(screen.getByText('Edit diagram'));
      fireEvent.change(screen.getByLabelText(/Only show objects tagged/), { target: { value: tags } });
      fireEvent.submit((screen.getByLabelText('Name of diagram Parties') as HTMLInputElement).form!);
    };
    edit('place, party');
    await act(async () => {});
    edit('party, place');
    await act(async () => {});
    edit('');
    await act(async () => {});
    expect(posted).toEqual([
      [{ op: 'updateDiagram', id: 'dgm_parties', set: { tags: ['place', 'party'] } }],
      [{ op: 'updateDiagram', id: 'dgm_parties', unset: ['tags'] }],
    ]);
    expect(doc().diagrams[0]!.tags).toBeUndefined();
    expect(shown()).toEqual(['obj_address', 'obj_customer']);
  });

  it('a layout save drops positions of objects the filter no longer selects', async () => {
    const { posted, node } = setup(tagged());
    await drag(node('obj_customer'), 47, 61);
    expect(posted).toHaveLength(1);
    const [op] = posted[0]!;
    expect(op!.op === 'setLayout' && op.nodes.map((n) => n.ref)).toEqual(['obj_customer']);
  });

  it('the Tags field trims and dedupes, a suggestion adds a tag, and an undeclared tag is explained', () => {
    const d = tagged(['place']);
    d.settings.tags = ['party', 'place'];
    d.objects.find((o) => o.id === 'obj_customer')!.tags = ['party', 'vip'];
    const i = d.objects.findIndex((o) => o.id === 'obj_customer');
    const warning: Diagnostic = { code: 'TAG_UNDECLARED', severity: 'warning', path: `/objects/${i}/tags/1`, objectId: 'obj_customer', message: '' };
    const posted: ModelOp[][] = [];
    render(<PropertiesPanel doc={d} selection={{ kind: 'object', id: 'obj_customer' }} select={() => {}} emit={(ops) => void posted.push(ops)} diagnostics={[warning]} />);
    const tags = screen.getByLabelText('Tags') as HTMLInputElement;
    expect(tags.value).toBe('party, vip');
    fireEvent.change(tags, { target: { value: ' vip, party,vip , ' } });
    fireEvent.blur(tags);
    fireEvent.change(tags, { target: { value: '' } });
    fireEvent.blur(tags);
    fireEvent.click(screen.getByRole('button', { name: 'Add tag place' }));
    expect(posted).toEqual([
      [{ op: 'updateObject', id: 'obj_customer', set: { tags: ['vip', 'party'] } }],
      [{ op: 'updateObject', id: 'obj_customer', unset: ['tags'] }],
      [{ op: 'updateObject', id: 'obj_customer', set: { tags: ['party', 'vip', 'place'] } }],
    ]);
    for (const ops of posted) expect(applyText('model', serialize(d, modelKind), ops).ok).toBe(true);
    expect(screen.getByRole('note').textContent).toBe('Customer: the tag "vip" is not in this model\'s list of tags. Check its spelling, or add it to the list in the model\'s settings.');
  });
});
