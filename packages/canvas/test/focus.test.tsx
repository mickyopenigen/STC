// #72: focus mode (view state only) and the properties popover.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ModelDoc } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import { placePopover } from '../src/components/Popover.js';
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
    expect(dialog()).toBeNull(); // a single click only focuses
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

describe('properties popover', () => {
  it('opens on double-click with focus inside, suppresses shortcuts, and Escape returns focus to the node', () => {
    const { node, posted, marked } = setup(exampleModel('customer'));
    fireEvent.doubleClick(header('Customer'));
    expect(dialog()).not.toBeNull();
    expect(document.activeElement).toBe(dialog());
    expect(screen.getByRole('complementary', { name: 'Properties of object Customer' })).toBeTruthy();
    for (const key of ['a', 'Delete', 'F2']) fireEvent.keyDown(screen.getByRole('button', { name: 'Close properties' }), { key });
    expect(posted).toEqual([]);
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(node('obj_customer'));
    expect(marked('stc-focus')).toContain('obj_customer'); // still selected
  });

  it('opens from the header button and from Enter on a focused node; closes on a canvas click', () => {
    const { node, container } = setup(exampleModel('customer'));
    // Nodes stay visibility:hidden in jsdom (never measured), so find the header button by its label attribute.
    fireEvent.click(container.querySelector('button[aria-label="Properties of Address"]')!);
    expect(screen.getByRole('complementary', { name: 'Properties of object Address' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close properties' }));
    expect(dialog()).toBeNull();
    fireEvent.keyDown(node('obj_customer'), { key: 'Enter' });
    expect(screen.getByRole('complementary', { name: 'Properties of object Customer' })).toBeTruthy();
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    expect(dialog()).toBeNull();
  });

  it('follows the selection while open: an attribute row shows the attribute', () => {
    setup(exampleModel('customer'));
    fireEvent.doubleClick(header('Customer'));
    fireEvent.click(screen.getByText('Email', { selector: '.stc-row-name' }).closest('button')!);
    expect(screen.getByRole('complementary', { name: 'Properties of attribute Email' })).toBeTruthy();
  });
});

describe('placePopover', () => {
  const box = { w: 1000, h: 600 };
  it('sits beside the node without covering it and stays inside the view', () => {
    expect(placePopover({ x: 100, y: 100, w: 200, h: 100 }, 360, 300, box)).toEqual({ left: 308, top: 100 }); // right
    expect(placePopover({ x: 700, y: 500, w: 200, h: 100 }, 360, 300, box)).toEqual({ left: 332, top: 292 }); // left, clamped up
    expect(placePopover({ x: 300, y: 50, w: 600, h: 100 }, 360, 300, box)).toEqual({ left: 300, top: 158 }); // below
    expect(placePopover({ x: 300, y: 400, w: 600, h: 150 }, 360, 300, box)).toEqual({ left: 300, top: 92 }); // above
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
