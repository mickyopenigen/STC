// #72: focus mode (view state only); #216: the docked properties panel.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ModelDoc } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import { panelSide } from '../src/components/TableNode.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import { buildGraph, neighbourhood, type ViewLayer } from '../src/view/graph.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const account = exampleModel('product').objects.find((o) => o.id === 'obj_account')!;
const ghosts = [{ ref: 'product:obj_account', object: account, path: '/objects/0' }];
/** Customer with a diagram placing the imported Account, which the registry links to Customer ("holds"). */
function withGhost(): ModelDoc {
  const doc = structuredClone(exampleModel('customer'));
  doc.diagrams = [{ id: 'dgm_b', name: 'Holdings', nodes: [{ ref: 'product:obj_account', x: 600, y: 0 }] }];
  return doc;
}

function setup(doc: ModelDoc, layer: ViewLayer = 'logical', extra: Partial<StateMessage> = {}) {
  const posted: CanvasToHost[] = [];
  const state: StateMessage = { type: 'state', version: 1, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false, ...extra };
  const view = render(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  const node = (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  // jsdom never measures handles, so React Flow draws no edges here; edge focus is covered by the neighbourhood tests.
  /** Node ids carrying a focus-mode class, sorted. */
  const marked = (cls: 'stc-focus' | 'stc-dim') => [...view.container.querySelectorAll<HTMLElement>(`.${cls}`)].map((e) => e.dataset.id).sort();
  return { posted, node, marked, ...view };
}

const header = (name: string) => [...document.querySelectorAll<HTMLElement>('.stc-node-header')].find((e) => e.textContent === name)!;
const dialog = () => screen.queryByRole('dialog', { name: 'Properties' });
const setDepth = (n: number) => fireEvent.change(screen.getByLabelText('Connection depth'), { target: { value: String(n) } });

describe('neighbourhood', () => {
  const edges = [
    { id: 'ab', source: 'a', target: 'b' },
    { id: 'cb', source: 'c', target: 'b' },
    { id: 'cd', source: 'c', target: 'd' },
  ];
  it('walks edges both ways up to the depth and keeps the edges among the reached nodes', () => {
    expect(neighbourhood(edges, 'b', 1)).toEqual({ nodes: new Set(['b', 'a', 'c']), edges: new Set(['ab', 'cb']) });
    expect(neighbourhood(edges, 'a', 2)).toEqual({ nodes: new Set(['a', 'b', 'c']), edges: new Set(['ab', 'cb']) });
    expect(neighbourhood(edges, 'a', 3).nodes.size).toBe(4);
  });

  it('includes registry-link edges to ghosts and FK edges between tables', () => {
    const doc = withGhost();
    const logical = buildGraph(doc, 'logical', { registry: exampleRegistry });
    expect([...neighbourhood(logical.edges, 'obj_address', 1).edges]).toEqual(['rel_customer_address']);
    expect([...neighbourhood(logical.edges, 'obj_customer', 1).edges].sort()).toEqual(['lnk_holds', 'rel_customer_address']);
    const physical = buildGraph(doc, 'physical', { registry: exampleRegistry });
    expect([...neighbourhood(physical.edges, 'tbl_address', 1).edges]).toEqual(['tbl_customer_address#fk1']);
  });
});

describe('focus mode', () => {
  it('logical: dims unconnected nodes and edges, highlights keys, follows the depth control and clears with the selection', () => {
    const { node, marked, posted, container } = setup(withGhost(), 'logical', { ghosts });
    expect(marked('stc-dim')).toEqual([]);
    expect(screen.queryByLabelText('Connection depth')).toBeNull();

    fireEvent.click(header('Address'));
    expect(marked('stc-focus')).toEqual(['obj_address', 'obj_customer']);
    expect(marked('stc-dim')).toEqual(['product:obj_account']);
    expect(node('obj_address').querySelector('.stc-row-iskey')?.textContent).toContain('Address id');

    setDepth(2);
    expect(marked('stc-dim')).toEqual([]);
    expect(marked('stc-focus')).toEqual(['obj_address', 'obj_customer', 'product:obj_account']);
    expect(node('product:obj_account').querySelector('.stc-row-iskey')).not.toBeNull();

    fireEvent.click(container.querySelector('.react-flow__pane')!);
    expect(marked('stc-focus')).toEqual([]);
    expect(marked('stc-dim')).toEqual([]);
    expect(posted).toEqual([]); // view state only
  });

  it('says what it shows while it fades boxes, and Show all clears it (#214)', () => {
    const { marked, node, posted } = setup(withGhost(), 'logical', { ghosts });
    fireEvent.click(header('Address'));
    expect(document.querySelector('.stc-focus-note')!.textContent).toBe('Showing Address and its neighbours. Show all');
    setDepth(2); // nothing faded, nothing to say
    expect(document.querySelector('.stc-focus-note')).toBeNull();
    setDepth(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(marked('stc-dim')).toEqual([]);
    expect(document.querySelector('.stc-focus-note')).toBeNull();
    expect(document.activeElement).toBe(node('obj_address'));
    expect(posted).toEqual([]);
  });

  it('keeps the note and the depth control off the diagram, where they would cover a box (#301)', () => {
    setup(withGhost(), 'logical', { ghosts });
    fireEvent.click(header('Address'));
    expect(document.querySelector('.stc-focus-note')!.closest('.stc-flow')).toBeNull();
    expect(screen.getByLabelText('Connection depth').closest('.stc-flow')).toBeNull();
  });

  it('physical: focuses tables over FK edges and highlights PK/FK columns', () => {
    const { node, marked, posted } = setup(exampleModel('customer'), 'physical');
    fireEvent.click(node('tbl_address'));
    expect(marked('stc-focus')).toEqual(['tbl_address', 'tbl_customer_address']);
    expect(marked('stc-dim')).toEqual(['tbl_customer', 'tbl_holds']);
    expect(node('tbl_customer_address').querySelectorAll('.stc-row-iskey').length).toBeGreaterThan(0);
    setDepth(2);
    expect(marked('stc-dim')).toEqual(['tbl_holds']);
    expect(dialog()).toBeNull(); // no properties for generated tables
    expect(posted).toEqual([]);
  });
});

describe('layer switch (#119)', () => {
  it('drops a selection the new layer does not show, so nothing is left dimmed', () => {
    const doc = withGhost();
    const { node, marked, rerender, posted } = setup(doc, 'logical', { ghosts });
    fireEvent.click(header('Address'));
    expect(marked('stc-dim').length).toBeGreaterThan(0);
    const state: StateMessage = { type: 'state', version: 1, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false, ghosts };
    const show = (layer: ViewLayer) => rerender(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
    show('physical');
    expect(marked('stc-dim')).toEqual([]);
    expect(marked('stc-focus')).toEqual([]);
    fireEvent.click(node('tbl_address'));
    expect(marked('stc-focus')).toContain('tbl_address');
    show('logical');
    expect(marked('stc-dim')).toEqual([]);
    expect(posted).toEqual([]);
  });
});

describe('properties panel (#216)', () => {
  const panel = (name: string) => screen.queryByRole('complementary', { name: `Properties of ${name}` });
  const visible = (el: Element) => !el.closest('details:not([open])');

  it('a single click only selects; a double-click, Enter or ⋯ opens it (#308)', () => {
    const { container, marked, node } = setup(exampleModel('customer'));
    fireEvent.click(header('Customer'));
    expect(marked('stc-focus')).toContain('obj_customer');
    fireEvent.click(screen.getByText('Email', { selector: '.stc-row-name' }).closest('button')!);
    expect(dialog()).toBeNull();
    fireEvent.doubleClick(header('Address'));
    expect(panel('object Address')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close properties' }));
    expect(dialog()).toBeNull();
    fireEvent.keyDown(node('obj_address'), { key: 'Enter' });
    expect(panel('object Address')).toBeTruthy();
    fireEvent.click(header('Customer')); // an open panel follows the selection
    expect(panel('object Customer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close properties' }));
    fireEvent.click(container.querySelector('button[aria-label="Properties of Customer"]')!);
    expect(panel('object Customer')).toBeTruthy();
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    expect(dialog()).toBeNull();
  });

  it('sits beside the diagram, not over it', () => {
    setup(exampleModel('customer'));
    fireEvent.doubleClick(header('Customer'));
    expect(dialog()!.previousElementSibling!.className).toContain('stc-flow');
  });

  it('a single click leaves focus alone, so A and F2 still act on the node', () => {
    const { node } = setup(exampleModel('customer'));
    node('obj_customer').focus();
    fireEvent.click(header('Customer'));
    expect(document.activeElement).toBe(node('obj_customer'));
    fireEvent.keyDown(document.activeElement!, { key: 'F2' });
    expect(screen.getByLabelText('Rename Customer')).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('Rename Customer'), { key: 'Escape' });
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    expect(screen.getByLabelText('New attribute of Customer: name')).toBeTruthy();
  });

  it('Enter opens it with focus inside, suppresses shortcuts, and Escape returns focus to the node', () => {
    const { node, posted, marked } = setup(exampleModel('customer'));
    fireEvent.keyDown(node('obj_customer'), { key: 'Enter' });
    expect(document.activeElement).toBe(dialog());
    for (const key of ['a', 'Delete', 'F2']) fireEvent.keyDown(screen.getByRole('button', { name: 'Close properties' }), { key });
    expect(posted).toEqual([]);
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(node('obj_customer'));
    expect(marked('stc-focus')).toContain('obj_customer'); // still selected
  });

  it('shows Name, then the add-attribute box, with the advanced fields folded away', () => {
    setup(exampleModel('customer'));
    fireEvent.doubleClick(header('Customer'));
    const controls = [...dialog()!.querySelectorAll('input, select, textarea')].filter(visible);
    expect(controls.slice(0, 3)).toEqual([screen.getByLabelText('Name'), screen.getByLabelText('New attribute name'), screen.getByLabelText('New attribute type')]);
    for (const label of ['Grain', 'Volume estimate', 'Implements (object IDs)', 'Rules (JSON)', 'Pattern']) expect(visible(screen.getByLabelText(label)), label).toBe(false);
    expect(screen.getByText('Advanced').tagName).toBe('SUMMARY'); // a native, keyboard-operable toggle
    // Surrogate key and history are beside the key (#313).
    for (const label of ['Key kind', 'Keep history', 'Description', 'Is a kind of', 'Tags']) expect(visible(screen.getByLabelText(label)), label).toBe(true);
  });

  it('a double-click on an attribute row opens the attribute; the breadcrumb leads back, also from a relationship opened from an object', () => {
    setup(exampleModel('customer'));
    fireEvent.doubleClick(screen.getByText('Email', { selector: '.stc-row-name' }).closest('button')!);
    expect(panel('attribute Email')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Customer > attribute Email');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Customer' }));
    expect(panel('object Customer')).toBeTruthy();
    expect(document.activeElement).toBe(dialog()); // the pressed link is gone; focus is not lost with it
    fireEvent.click(screen.getByRole('region', { name: 'Relationships' }).querySelector('li button')!);
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toMatch(/^Customer > relationship /);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Customer' }));
    expect(panel('object Customer')).toBeTruthy();
  });

  it('a half-typed new attribute does not carry over to the next object', () => {
    setup(exampleModel('customer'));
    fireEvent.doubleClick(header('Customer'));
    fireEvent.change(screen.getByLabelText('New attribute name'), { target: { value: 'Segm' } });
    fireEvent.click(header('Address'));
    expect((screen.getByLabelText('New attribute name') as HTMLInputElement).value).toBe('');
  });
});

describe('+ Add attribute in a node (#216)', () => {
  it('opens the row A opens, and Enter on it does not open the panel', () => {
    const { node, posted } = setup(withGhost(), 'logical', { ghosts });
    const add = node('obj_address').querySelector<HTMLElement>('.stc-node-add')!;
    expect(add.getAttribute('aria-label')).toBe('Add attribute to Address');
    expect(fireEvent.keyDown(add, { key: 'Enter' })).toBe(true); // not prevented: the browser presses the button
    expect(dialog()).toBeNull();
    fireEvent.click(add);
    expect(screen.getByLabelText('New attribute of Address: name')).toBeTruthy();
    expect(posted).toEqual([]); // nothing is added before it has a name (#272)
    expect(node('product:obj_account').querySelector('.stc-node-add')).toBeNull(); // imported: read-only
  });

  it.each(['conceptual', 'physical'] as const)('is absent on the %s layer', (layer) => {
    const { container } = setup(exampleModel('customer'), layer);
    expect(container.querySelector('.stc-node-add')).toBeNull();
  });
});

describe('panelSide (#119)', () => {
  const view = { top: 0, bottom: 800 };
  it('opens below when it fits, else above when there is more room, and caps the height at that room', () => {
    expect(panelSide({ top: 100, bottom: 300 }, view, 200)).toEqual({ above: false, room: 492 });
    expect(panelSide({ top: 500, bottom: 700 }, view, 200)).toEqual({ above: true, room: 492 });
    expect(panelSide({ top: 100, bottom: 700 }, view, 200)).toEqual({ above: false, room: 92 }); // less room above: stays below, scrolls
  });
});
