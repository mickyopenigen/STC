// Each UI action emits exactly the expected op batch; read-only elements emit none.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, modelKind, serialize } from '@stc/core';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

/** The host's path for a batch: core accepts it against the document the canvas was showing. */
function expectApplies(doc: ModelDoc, batches: ModelOp[][]) {
  for (const ops of batches) expect(applyText('model', serialize(doc, modelKind), ops)).toMatchObject({ ok: true, changed: true });
}

const account = exampleModel('product').objects.find((o) => o.id === 'obj_account')!;

function setup(doc: ModelDoc, layer: ViewLayer = 'logical', extra: Partial<StateMessage> = {}) {
  const posted: CanvasToHost[] = [];
  const state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false, ...extra };
  const view = render(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  const node = (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const ops = () => posted.flatMap((m) => (m.type === 'ops' ? [m] : []));
  return { posted, ops, node, ...view };
}

const withDiagrams = (id: string): ModelDoc => {
  const doc = structuredClone(exampleModel(id));
  doc.diagrams = [
    { id: 'dgm_a', name: 'Overview', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }] },
    { id: 'dgm_b', name: 'Holdings', nodes: [{ ref: 'product:obj_account', x: 600, y: 0 }] },
  ];
  return doc;
};

describe('shortcuts', () => {
  it('A adds an attribute, Delete removes, F2 renames: one batch each, at the state version', () => {
    const { node, ops } = setup(exampleModel('customer'));
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    fireEvent.keyDown(node('obj_customer'), { key: 'Delete' });
    fireEvent.keyDown(node('obj_customer'), { key: 'F2' });
    const input = screen.getByLabelText('Rename Customer') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Client' } });
    fireEvent.submit(input.form!);
    expect(ops()).toEqual([
      { type: 'ops', baseVersion: 7, ops: [{ op: 'addAttribute', objectId: 'obj_customer', name: 'New attribute', logicalType: 'string' }] },
      {
        type: 'ops',
        baseVersion: 7,
        ops: [
          { op: 'removeRelationship', id: 'rel_customer_address' },
          { op: 'removeObject', id: 'obj_customer' },
        ],
      },
      { type: 'ops', baseVersion: 7, ops: [{ op: 'updateObject', id: 'obj_customer', set: { name: 'Client' } }] },
    ]);
    expect(screen.queryByLabelText('Rename Customer')).toBeNull();
    // Delete takes Customer's relationships with it, so core accepts every batch.
    expectApplies(
      exampleModel('customer'),
      ops().map((m) => m.ops),
    );
  });

  it('an unchanged rename, typing in a field and modified keys emit nothing', () => {
    const { node, ops } = setup(exampleModel('customer'));
    fireEvent.keyDown(node('obj_customer'), { key: 'F2' });
    fireEvent.submit((screen.getByLabelText('Rename Customer') as HTMLInputElement).form!);
    fireEvent.keyDown(screen.getByLabelText('Search objects'), { key: 'Delete' });
    fireEvent.keyDown(node('obj_customer'), { key: 'a', ctrlKey: true });
    expect(ops()).toEqual([]);
  });

  it('conceptual layer does not add attributes', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.objects[1]!.layers = ['conceptual', 'logical'];
    const { node, ops } = setup(doc, 'conceptual');
    fireEvent.keyDown(node('obj_customer'), { key: 'a' });
    expect(ops()).toEqual([]);
  });
});

describe('ghost nodes', () => {
  // Acceptance: ghost nodes emit no ops on edit attempts.
  it('emit no ops on edit attempts and offer "Open source model"', () => {
    const doc = withDiagrams('customer');
    const { node, ops, posted, container } = setup(doc, 'logical', { ghosts: [{ ref: 'product:obj_account', object: account, path: '/objects/0' }] });
    fireEvent.change(screen.getByLabelText('Diagram'), { target: { value: 'dgm_b' } });
    const ghost = node('product:obj_account');
    expect(ghost.textContent).toContain('Account');
    for (const key of ['a', 'A', 'Delete', 'Backspace', 'F2']) fireEvent.keyDown(ghost, { key });
    fireEvent.doubleClick(ghost);
    expect(ops()).toEqual([]);
    expect(container.querySelector('.stc-node-ghost input, .stc-node-ghost [contenteditable]')).toBeNull();
    fireEvent.click(screen.getByText('Open source model'));
    expect(posted).toEqual([{ type: 'goToSource', location: { file: 'model', modelId: 'product', id: 'obj_account', path: '/objects/0' } }]);
  });
});

describe('diagrams and auto-layout', () => {
  it('auto-layout emits one setLayout for the chosen diagram', () => {
    const doc = withDiagrams('customer');
    const { ops } = setup(doc);
    fireEvent.change(screen.getByLabelText('Diagram'), { target: { value: 'dgm_b' } });
    fireEvent.click(screen.getByText('Auto-layout'));
    expect(ops()).toHaveLength(1);
    const [op] = ops()[0]!.ops;
    expect(op).toMatchObject({ op: 'setLayout', diagramId: 'dgm_b' });
    expect(op!.op === 'setLayout' && op.nodes.map((n) => n.ref)).toEqual(['obj_address', 'obj_customer', 'product:obj_account']);
    expectApplies(doc, [ops()[0]!.ops]);
  });

  it('physical layer: auto-layout saves table positions by tbl_ id (D65), drops stale table nodes, never edits physical', () => {
    const doc = withDiagrams('customer');
    doc.diagrams[0]!.nodes.push({ ref: 'tbl_gone', x: 0, y: 400 });
    const { ops } = setup(doc, 'physical');
    expect(screen.getByText('New diagram')).toBeTruthy();
    fireEvent.click(screen.getByText('Auto-layout'));
    expect(ops()).toHaveLength(1);
    const [op] = ops()[0]!.ops;
    expect(op!.op === 'setLayout' && op.nodes.map((n) => n.ref)).toEqual(['obj_customer', 'tbl_address', 'tbl_customer', 'tbl_customer_address', 'tbl_holds']);
    const r = applyText('model', serialize(doc, modelKind), [op!]);
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(r.ok && (JSON.parse(r.text) as ModelDoc).physical).toEqual(doc.physical);
  });
});

describe('physical layer', () => {
  it('ignores every shortcut', () => {
    const { container, ops } = setup(exampleModel('customer'), 'physical');
    for (const el of container.querySelectorAll<HTMLElement>('.react-flow__node')) {
      for (const key of ['a', 'Delete', 'Backspace', 'F2']) fireEvent.keyDown(el, { key });
    }
    expect(ops()).toEqual([]);
    expect(screen.queryByText(/^Rename /)).toBeNull();
  });
});

describe('Add object', () => {
  it('adds a uniquely named New object, then selects it and opens the rename bar; Escape keeps the name', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.objects[0]!.name = 'new OBJECT'; // taken, case-insensitively
    const { ops, node, rerender } = setup(doc, 'conceptual');
    fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    const batch = ops()[0]!.ops;
    expect(batch).toEqual([{ op: 'addObject', name: 'New object 2', layers: ['conceptual'] }]);
    const r = applyText('model', serialize(doc, modelKind), batch);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const next = JSON.parse(r.text) as ModelDoc;
    const id = next.objects.find((o) => o.name === 'New object 2')!.id;
    rerender(<Canvas state={{ type: 'state', version: 8, doc: next, diagnostics: [], registry: exampleRegistry, physicalStale: false }} layer="conceptual" onLayerChange={() => {}} host={{ post: () => {} }} />);
    expect(node(id).classList.contains('selected')).toBe(true);
    const input = screen.getByLabelText('Rename New object 2') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('Rename New object 2')).toBeNull();
    expect(ops()).toHaveLength(1);
  });
});

describe('search', () => {
  it('jumps to and selects the matching object, or says nothing matched', () => {
    const { node } = setup(exampleModel('customer'));
    const search = screen.getByLabelText('Search objects');
    fireEvent.change(search, { target: { value: 'addr' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByText('Showing Address.')).toBeTruthy();
    expect(node('obj_address').classList.contains('selected')).toBe(true);
    fireEvent.change(search, { target: { value: 'nothing' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByText('No object matches "nothing".')).toBeTruthy();
  });

  it('/ and Ctrl+F focus the search box from a node or the body, but not from another field', () => {
    const { node } = setup(exampleModel('customer'));
    const search = screen.getByLabelText('Search objects');
    fireEvent.keyDown(node('obj_customer'), { key: '/' });
    expect(document.activeElement).toBe(search);
    search.blur();
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true }); // after a click on empty canvas, focus is on the body
    expect(document.activeElement).toBe(search);
    search.blur();
    fireEvent.click(screen.getByText('Valid value lists'));
    fireEvent.keyDown(screen.getByLabelText('New VVL name'), { key: '/' });
    expect(document.activeElement).not.toBe(search);
  });
});

describe('VVL manager', () => {
  let doc: ModelDoc;
  function open() {
    doc = structuredClone(exampleModel('customer'));
    doc.vvls = [{ id: 'vvl_segment', name: 'Segment', values: [{ code: 'RETAIL', label: 'Retail' }, { code: 'OLD', status: 'deprecated' }] }];
    doc.objects[1]!.attributes[1]!.vvlRef = 'vvl_segment';
    const s = setup(doc);
    fireEvent.click(screen.getByText('Valid value lists'));
    return s;
  }

  it('lists values, status and where each VVL is used', () => {
    const { posted } = open();
    expect(screen.getByLabelText('Uses of Segment').textContent).toBe('Customer › Full name');
    expect(screen.queryByLabelText('Deprecate OLD')).toBeNull();
    expect(screen.getByLabelText('Imported VVLs').textContent).toContain('reference:vvl_country');
    fireEvent.click(screen.getByText('Customer › Full name'));
    expect(posted).toEqual([{ type: 'goToSource', location: { file: 'model', modelId: 'customer', id: 'att_full_name', path: '/objects/1/attributes/1/vvlRef' } }]);
  });

  it('creates, renames, adds, relabels and deprecates: one batch each', () => {
    const { ops } = open();
    fireEvent.change(screen.getByLabelText('New VVL name'), { target: { value: 'Channel' } });
    fireEvent.click(screen.getByText('Add VVL'));
    const name = screen.getByLabelText('Name of VVL vvl_segment');
    fireEvent.change(name, { target: { value: 'Customer segment' } });
    fireEvent.blur(name);
    fireEvent.change(screen.getByLabelText('New code for Segment'), { target: { value: 'SME' } });
    fireEvent.change(screen.getByLabelText('New label for Segment'), { target: { value: 'Small business' } });
    fireEvent.click(screen.getByText('Add value'));
    const label = screen.getByLabelText('Label of RETAIL');
    fireEvent.change(label, { target: { value: '' } });
    fireEvent.blur(label);
    fireEvent.click(screen.getByLabelText('Deprecate RETAIL'));
    expect(ops().map((m) => m.ops)).toEqual([
      [{ op: 'addVvl', name: 'Channel' }],
      [{ op: 'updateVvl', id: 'vvl_segment', set: { name: 'Customer segment' } }],
      [{ op: 'addVvlValue', vvlId: 'vvl_segment', code: 'SME', fields: { label: 'Small business' } }],
      [{ op: 'updateVvlValue', vvlId: 'vvl_segment', code: 'RETAIL', unset: ['label'] }],
      [{ op: 'deprecateVvlValue', vvlId: 'vvl_segment', code: 'RETAIL' }],
    ]);
    expectApplies(doc, ops().map((m) => m.ops));
  });

  it('an untouched field emits nothing on blur', () => {
    const { ops } = open();
    fireEvent.blur(screen.getByLabelText('Label of RETAIL'));
    fireEvent.blur(screen.getByLabelText('Name of VVL vvl_segment'));
    expect(ops()).toEqual([]);
  });
});

describe('landscape', () => {
  it('shows registry models as clusters', () => {
    const { container } = setup(exampleModel('customer'));
    fireEvent.click(screen.getByText('Landscape'));
    const clusters = [...container.querySelectorAll('[role="group"]')].map((e) => e.getAttribute('aria-label'));
    expect(clusters).toEqual(expect.arrayContaining(['Model customer', 'Model product', 'Model reference']));
    expect(container.querySelector('.stc-member')?.textContent).toBe('Customer');
  });

  it('explains when there is no registry', () => {
    setup(exampleModel('customer'), 'logical', { registry: undefined });
    fireEvent.click(screen.getByText('Landscape'));
    expect(screen.getByText(/No registry was found/)).toBeTruthy();
  });
});
