// Each UI action emits exactly the expected op batch; read-only elements emit none.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { applyText, modelKind, serialize } from '@stc/core';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import { addVvlValues } from '../src/edit/ops.js';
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
    fireEvent.click(screen.getByRole('button', { name: 'Rename the table too' }));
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
  it('auto-layout emits one setLayout for the chosen diagram', async () => {
    const doc = withDiagrams('customer');
    const { ops } = setup(doc);
    fireEvent.change(screen.getByLabelText('Diagram'), { target: { value: 'dgm_b' } });
    fireEvent.click(screen.getByText('Auto-layout'));
    await waitFor(() => expect(ops()).toHaveLength(1));
    const [op] = ops()[0]!.ops;
    expect(op).toMatchObject({ op: 'setLayout', diagramId: 'dgm_b' });
    expect(op!.op === 'setLayout' && op.nodes.map((n) => n.ref)).toEqual(['obj_address', 'obj_customer', 'product:obj_account']);
    expectApplies(doc, [ops()[0]!.ops]);
  });

  it('drops a layout that lands after the user switched diagram', async () => {
    const { ops } = setup(withDiagrams('customer'));
    fireEvent.click(screen.getByText('Auto-layout'));
    fireEvent.change(screen.getByLabelText('Diagram'), { target: { value: 'dgm_b' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ops()).toEqual([]);
  });

  it('physical layer: auto-layout saves table positions by tbl_ id (D65), drops stale table nodes, never edits physical', async () => {
    const doc = withDiagrams('customer');
    doc.diagrams[0]!.nodes.push({ ref: 'tbl_gone', x: 0, y: 400 });
    const { ops } = setup(doc, 'physical');
    expect(screen.getByText('New diagram')).toBeTruthy();
    fireEvent.click(screen.getByText('Auto-layout'));
    await waitFor(() => expect(ops()).toHaveLength(1));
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
  const stateOf = (doc: ModelDoc, version: number): StateMessage => ({ type: 'state', version, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false });

  it('names first (unique default, Escape adds nothing), then selects the object core adds', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.objects[0]!.name = 'new OBJECT'; // taken, case-insensitively
    const { ops, node, rerender } = setup(doc, 'conceptual');
    const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    add();
    let input = screen.getByLabelText('New object name') as HTMLInputElement;
    expect([input.value, document.activeElement]).toEqual(['New object 2', input]);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('New object name')).toBeNull();
    expect(ops()).toEqual([]);
    add();
    input = screen.getByLabelText('New object name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Branch' } });
    fireEvent.submit(input.form!);
    const batch = ops()[0]!.ops;
    expect(batch).toEqual([{ op: 'addObject', name: 'Branch', layers: ['conceptual'] }]);
    const r = applyText('model', serialize(doc, modelKind), batch);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const props = { layer: 'conceptual' as const, onLayerChange: () => {}, host: { post: () => {} } };
    rerender(<Canvas state={stateOf(JSON.parse(r.text) as ModelDoc, 8)} {...props} />);
    expect(node('obj_branch').classList.contains('selected')).toBe(true);
    expect(screen.queryByLabelText('New object name')).toBeNull();
  });

  it('on a diagram, places the new object beside the selected one in the same batch (#214)', () => {
    const doc = withDiagrams('customer');
    const { ops } = setup(doc);
    fireEvent.click([...document.querySelectorAll<HTMLElement>('.stc-node-header')].find((e) => e.textContent === 'Customer')!);
    fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    const input = screen.getByLabelText('New object name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Address' } }); // taken as an id, so core gives it a suffix
    fireEvent.submit(input.form!);
    const batch = ops()[0]!.ops;
    expect(batch.map((o) => o.op)).toEqual(['addObject', 'setLayout']);
    const r = applyText('model', serialize(doc, modelKind), batch);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const after = JSON.parse(r.text) as ModelDoc;
    const added = after.objects.find((o) => !doc.objects.some((x) => x.id === o.id))!;
    const spot = after.diagrams[0]!.nodes.find((n) => n.ref === added.id)!;
    expect(Math.abs(spot.x) + Math.abs(spot.y)).toBeLessThanOrEqual(460); // one place away from Customer at 0, 0
  });

  it('without a diagram, adding an object moves none of the others and saves no positions (#214)', () => {
    const doc = exampleModel('customer');
    const posted: CanvasToHost[] = [];
    const props = { layer: 'logical' as const, onLayerChange: () => {}, host: { post: (m: CanvasToHost) => void posted.push(m) } };
    const { container, rerender } = render(<Canvas state={stateOf(doc, 7)} {...props} />);
    const places = () => Object.fromEntries([...container.querySelectorAll<HTMLElement>('.react-flow__node')].map((e) => [e.dataset.id, e.style.transform]));
    const before = places();
    fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    const input = screen.getByLabelText('New object name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Aardvark' } });
    fireEvent.submit(input.form!);
    const batch = posted.flatMap((m) => (m.type === 'ops' ? m.ops : []));
    expect(batch.map((o) => o.op)).toEqual(['addObject']);
    const r = applyText('model', serialize(doc, modelKind), batch);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    rerender(<Canvas state={stateOf(JSON.parse(r.text) as ModelDoc, 8)} {...props} />);
    const after = places();
    expect(after).toMatchObject(before);
    expect(Object.values(before)).not.toContain(after.obj_aardvark);
  });

  it('after a rejected add, a later state adding an unrelated object selects nothing', () => {
    const doc = exampleModel('customer');
    const first = stateOf(doc, 7);
    const props = { layer: 'conceptual' as const, onLayerChange: () => {}, host: { post: () => {} } };
    const { container, rerender } = render(<Canvas state={first} {...props} />);
    const node = (id: string) => container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
    fireEvent.click(screen.getByRole('button', { name: 'Add object' }));
    fireEvent.submit((screen.getByLabelText('New object name') as HTMLInputElement).form!);
    // A rejection arrives without new state (the host keeps the document as it was).
    rerender(<Canvas state={first} rejected={[{ code: 'X', severity: 'error', path: '', message: 'no' }]} {...props} />);
    const r = applyText('model', serialize(doc, modelKind), [{ op: 'addObject', name: 'Other', layers: ['conceptual'] }]);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    rerender(<Canvas state={stateOf(JSON.parse(r.text) as ModelDoc, 8)} {...props} />);
    expect(node('obj_other').classList.contains('selected')).toBe(false);
  });
});

describe('A shortcut (#119)', () => {
  it('a second A gets a unique name, then the rename bar opens on the new row', () => {
    const doc = exampleModel('customer');
    const posted: CanvasToHost[] = [];
    const props = { layer: 'logical' as const, onLayerChange: () => {}, host: { post: (m: CanvasToHost) => void posted.push(m) } };
    const stateOf = (d: ModelDoc, version: number): StateMessage => ({ type: 'state', version, doc: d, diagnostics: [], registry: exampleRegistry, physicalStale: false });
    const { container, rerender } = render(<Canvas state={stateOf(doc, 7)} {...props} />);
    const press = () => fireEvent.keyDown(container.querySelector<HTMLElement>('.react-flow__node[data-id="obj_customer"]')!, { key: 'a' });
    let text = serialize(doc, modelKind);
    for (const [i, name] of ['New attribute', 'New attribute 2'].entries()) {
      press();
      const batch = (posted.at(-1) as { ops: ModelOp[] }).ops;
      expect(batch).toEqual([{ op: 'addAttribute', objectId: 'obj_customer', name, logicalType: 'string' }]);
      const r = applyText('model', text, batch);
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      text = r.text;
      rerender(<Canvas state={stateOf(JSON.parse(text) as ModelDoc, 8 + i)} {...props} />);
      const input = screen.getByLabelText(`Rename ${name}`) as HTMLInputElement;
      expect(input.value).toBe(name);
      if (i === 0) fireEvent.keyDown(input, { key: 'Escape' }); // keeps the default name
      else {
        // The bar names a new attribute, so it takes the shorthand of the panel's box (#215).
        const sent = posted.length;
        fireEvent.change(input, { target: { value: 'Nickname: text' } });
        fireEvent.submit(input.form!);
        expect(screen.getByText(/^"text" is not a type\./)).toBeTruthy();
        expect(posted).toHaveLength(sent);
        fireEvent.change(input, { target: { value: 'Nickname*: string(40)' } });
        fireEvent.submit(input.form!);
      }
    }
    const added = (JSON.parse(text) as ModelDoc).objects.find((o) => o.id === 'obj_customer')!.attributes.find((a) => a.name === 'New attribute 2')!;
    expect(posted.at(-1)).toEqual({ type: 'ops', baseVersion: 9, ops: [{ op: 'updateAttribute', id: added.id, set: { name: 'Nickname', logicalType: 'string', length: 40, keyRole: 'primary' } }] });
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
    fireEvent.click(screen.getByText('Code lists'));
    fireEvent.keyDown(screen.getByLabelText('New code list name'), { key: '/' });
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
    fireEvent.click(screen.getByText('Code lists'));
    return s;
  }

  it('lists values, status and where each VVL is used', () => {
    const { posted } = open();
    expect(screen.getByLabelText('Uses of Segment').textContent).toBe('Customer › Full name');
    expect(screen.queryByLabelText('Deprecate OLD')).toBeNull();
    expect(screen.getByLabelText('Imported code lists').textContent).toContain('reference:vvl_country');
    fireEvent.click(screen.getByText('Customer › Full name'));
    expect(posted).toEqual([{ type: 'goToSource', location: { file: 'model', modelId: 'customer', id: 'att_full_name', path: '/objects/1/attributes/1/vvlRef' } }]);
  });

  it('creates, renames, adds, relabels and deprecates: one batch each', () => {
    const { ops } = open();
    fireEvent.change(screen.getByLabelText('New code list name'), { target: { value: 'Channel' } });
    fireEvent.click(screen.getByText('Add code list'));
    const name = screen.getByLabelText('Name of code list Segment');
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
    fireEvent.blur(screen.getByLabelText('Name of code list Segment'));
    expect(ops()).toEqual([]);
  });

  const paste = (text: string) => {
    fireEvent.change(screen.getByLabelText('Several values for Segment, one per line'), { target: { value: text } });
    fireEvent.click(screen.getByText('Add values'));
  };

  it('pasted lines become one batch; skipped lines are named (#219)', () => {
    const { ops } = open();
    paste('NEW - New customer\nSME\tSmall business\n\n  IN-PROGRESS  \nVIP – Private - bank\nCORP -\nRETAIL - Again\nNEW\n - Orphan\n');
    expect(ops().map((m) => m.ops)).toEqual([
      [
        { op: 'addVvlValue', vvlId: 'vvl_segment', code: 'NEW', fields: { label: 'New customer' } },
        { op: 'addVvlValue', vvlId: 'vvl_segment', code: 'SME', fields: { label: 'Small business' } },
        { op: 'addVvlValue', vvlId: 'vvl_segment', code: 'IN-PROGRESS' },
        { op: 'addVvlValue', vvlId: 'vvl_segment', code: 'VIP', fields: { label: 'Private - bank' } },
        { op: 'addVvlValue', vvlId: 'vvl_segment', code: 'CORP' },
      ],
    ]);
    expect(screen.getByText('Skipped: RETAIL (already in the list), NEW (repeated), "- Orphan" (no code).')).toBeTruthy();
    expectApplies(doc, ops().map((m) => m.ops));
  });

  it('CRLF and tabs never reach a code, and a paste with nothing new keeps its text and emits nothing', () => {
    // On the helper: a textarea normalizes CRLF itself.
    expect(addVvlValues({ id: 'vvl_x', values: [] }, 'A\tOne\ttwo\r\nB - Two\r\n\tThree')).toEqual({
      ops: [
        { op: 'addVvlValue', vvlId: 'vvl_x', code: 'A', fields: { label: 'One two' } },
        { op: 'addVvlValue', vvlId: 'vvl_x', code: 'B', fields: { label: 'Two' } },
      ],
      skipped: ['"Three" (no code)'],
    });
    const { ops } = open();
    paste('RETAIL - Retail');
    expect(ops()).toEqual([]);
    expect((screen.getByLabelText('Several values for Segment, one per line') as HTMLTextAreaElement).value).toBe('RETAIL - Retail');
    fireEvent.change(screen.getByLabelText('New code for Segment'), { target: { value: 'RECEIVED\tReceived' } });
    fireEvent.click(screen.getByText('Add value'));
    expect(ops().map((m) => m.ops)).toEqual([[{ op: 'addVvlValue', vvlId: 'vvl_segment', code: 'RECEIVED', fields: { label: 'Received' } }]]);
  });

  it('deletes an unused list, and names the attributes that keep a used one', () => {
    const { ops } = open();
    fireEvent.click(screen.getByLabelText('Delete list Segment'));
    expect(ops()).toEqual([]);
    expect(screen.getByText(/^Not deleted: Segment is used by Customer › Full name\./)).toBeTruthy();
    cleanup();
    doc = structuredClone(doc);
    delete doc.objects[1]!.attributes[1]!.vvlRef;
    const unused = setup(doc);
    fireEvent.click(screen.getByText('Code lists'));
    fireEvent.click(screen.getByLabelText('Delete list Segment'));
    expect(unused.ops().map((m) => m.ops)).toEqual([[{ op: 'removeVvl', id: 'vvl_segment' }]]);
    expect(document.activeElement).toBe(screen.getByRole('complementary', { name: 'Code lists' }));
    expectApplies(doc, unused.ops().map((m) => m.ops));
  });

  it('does not delete a list another model uses, and names the model and attribute (#235)', () => {
    delete doc.objects[1]!.attributes[1]!.vvlRef;
    const at = { vvlId: 'vvl_segment', modelId: 'product', modelName: 'Product' };
    const use = { ...at, objectName: 'Account', attributeName: 'Segment', path: '/objects/0/attributes/3/vvlRef' };
    const { ops, posted } = setup(doc, 'logical', { vvlUsesElsewhere: [use] });
    fireEvent.click(screen.getByText('Code lists'));
    expect(screen.getByLabelText('Uses of Segment').textContent).toBe('Account › Segment in Product');
    fireEvent.click(screen.getByLabelText('Delete list Segment'));
    expect(screen.getByText('Not deleted: Segment is used by Account › Segment in Product. In the properties of each attribute, choose another list or (none) first.')).toBeTruthy();
    fireEvent.click(screen.getByText('Account › Segment in Product'));
    expect(posted).toContainEqual({ type: 'goToSource', location: { file: 'model', modelId: 'product', id: 'vvl_segment', path: use.path } });
    expect(ops()).toEqual([]);
    cleanup();
    const imported = setup(doc, 'logical', { vvlUsesElsewhere: [{ ...at, path: '/imports/0/vvls/0' }] });
    fireEvent.click(screen.getByText('Code lists'));
    fireEvent.click(screen.getByLabelText('Delete list Segment'));
    expect(screen.getByText(/^Not deleted: Segment is used by the imports of Product\..* take the list out there\.$/)).toBeTruthy();
    expect(imported.ops()).toEqual([]);
  });

  it('attaches a list to an attribute, and says so before replacing another list', () => {
    const { ops } = open();
    const pick = (object: string, attribute: string) => {
      fireEvent.change(screen.getByLabelText('Object to attach Segment to'), { target: { value: object } });
      fireEvent.change(screen.getByLabelText('Attribute to attach Segment to'), { target: { value: attribute } });
    };
    const group = within(screen.getByRole('group', { name: 'Attach Segment to an attribute' }));
    const customer = doc.objects[1]!;
    pick(customer.id, customer.attributes[2]!.id);
    expect(group.queryByRole('option', { name: 'Full name' })).toBeNull(); // already uses it
    fireEvent.click(group.getByText('Attach'));
    const address = doc.objects.find((o) => o.name === 'Address')!;
    const country = address.attributes.find((a) => a.vvlRef)!;
    pick(address.id, country.id);
    expect(screen.getByText('Country already uses the list reference:vvl_country. Replace list switches it to Segment.')).toBeTruthy();
    expect(ops()).toHaveLength(1);
    fireEvent.click(group.getByText('Replace list'));
    expect(ops().map((m) => m.ops)).toEqual([
      [{ op: 'assignVvl', attributeId: customer.attributes[2]!.id, vvlRef: 'vvl_segment' }],
      [{ op: 'assignVvl', attributeId: country.id, vvlRef: 'vvl_segment' }],
    ]);
    expectApplies(doc, ops().map((m) => m.ops));
  });
});

describe('VVL pill and imported VVLs (#143)', () => {
  const reference = exampleModel('reference');
  const i = reference.vvls.findIndex((v) => v.id === 'vvl_country');
  const country = { ref: 'reference:vvl_country', modelName: 'Reference', vvl: reference.vvls[i]!, path: `/vvls/${i}` };
  // Address › Country uses reference:vvl_country in the example.
  const pill = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button.stc-vvl-pill[aria-label="Allowed values of Country: Country"]')!;

  it('the pill tooltip lists the codes, cut after 10', () => {
    const { container } = setup(exampleModel('customer'), 'logical', { importedVvls: [country] });
    expect(pill(container).title).toBe('Allowed values (Country): DE, GB, IE, NL');
    cleanup();
    const many = { ...country, vvl: { ...country.vvl, values: Array.from({ length: 13 }, (_, n) => ({ code: `C${n}` })) } };
    const again = setup(exampleModel('customer'), 'logical', { importedVvls: [many] });
    expect(pill(again.container).title).toBe('Allowed values (Country): C0, C1, C2, C3, C4, C5, C6, C7, C8, C9 and 3 more');
  });

  it('clicking the pill opens the panel at that VVL, highlighted and focused, and emits no ops', () => {
    const { container, posted } = setup(exampleModel('customer'), 'logical', { importedVvls: [country] });
    expect(pill(container).tagName).toBe('BUTTON'); // a native button: Tab reaches it, Enter and Space activate it
    fireEvent.keyDown(pill(container), { key: 'Enter' }); // not the node's Enter (open properties) nor its Delete
    fireEvent.keyDown(pill(container), { key: 'Delete' });
    expect(screen.queryByRole('dialog', { name: 'Properties' })).toBeNull();
    fireEvent.click(pill(container));
    const section = screen.getByRole('region', { name: 'Code list Country from Reference (read-only)' });
    expect(section.className).toContain('stc-vvl-focus');
    expect(document.activeElement).toBe(section);
    expect(posted).toEqual([]);
  });

  it('imported values render read-only, with a link to the defining model', () => {
    const { posted } = setup(exampleModel('customer'), 'logical', { importedVvls: [country] });
    fireEvent.click(screen.getByText('Code lists'));
    const section = screen.getByRole('region', { name: 'Code list Country from Reference (read-only)' });
    expect([...section.querySelectorAll('tbody tr')].map((r) => r.textContent)).toEqual(['DEGermanyactive', 'GBUnited Kingdomactive', 'IEIrelandactive', 'NLNetherlandsactive']);
    expect(section.textContent).toContain('Countries the fictional lender serves.');
    expect(section.querySelectorAll('input, form').length).toBe(0);
    expect(screen.getByLabelText('Uses of Country').textContent).toBe('Address › Country');
    fireEvent.click(screen.getByText('Defined in Reference'));
    expect(posted).toEqual([{ type: 'goToSource', location: { file: 'model', modelId: 'reference', id: 'vvl_country', path: country.path } }]);
  });

  it('an import the host could not resolve shows as not found', () => {
    setup(exampleModel('customer'));
    fireEvent.click(screen.getByText('Code lists'));
    expect(screen.getByRole('region', { name: 'Code list reference:vvl_country (not found)' }).textContent).toContain('Not found');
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
