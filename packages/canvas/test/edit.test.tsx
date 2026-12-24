// Canvas editing (P1-04): every UI action posts exactly one op batch, and core accepts each batch.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider, type Edge, type EdgeProps } from '@xyflow/react';
import { applyText, physicalize, setIdentifying, type Diagnostic } from '@stc/core';
import { fkMappings } from '@stc/core/query';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { Canvas, edgeInteraction } from '../src/components/Canvas.js';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
import { GeneralisationEdge } from '../src/components/CrowsFootEdge.js';
import * as edit from '../src/edit/ops.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import { buildGraph, typeLabel } from '../src/view/graph.js';
import { plainText, where } from '../src/view/problems.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

/** Applies a batch with core, as the host would; fails the test on any error. */
function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}

function setup(doc: ModelDoc = exampleModel('customer'), layer: 'logical' | 'conceptual' | 'physical' = 'logical') {
  const posted: CanvasToHost[] = [];
  const state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false };
  render(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  /** The single batch posted since the last call; asserts exactly one and that core applies it. */
  const batch = (): ModelOpBatch => {
    const ops = posted.splice(0).filter((m) => m.type === 'ops');
    expect(ops).toHaveLength(1);
    const m = ops[0]!;
    if (m.type !== 'ops') throw new Error('unreachable');
    expect(m.baseVersion).toBe(7);
    apply(doc, m.ops);
    return m.ops;
  };
  return { posted, batch };
}

const button = (name: string) => screen.getByRole('button', { name });
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const type = (label: string, value: string) => {
  const el = field(label);
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};
const selectObject = (name: string) => fireEvent.doubleClick([...document.querySelectorAll('.stc-node-header')].find((e) => e.textContent === name)!);

describe('canvas actions emit one op batch each', () => {
  it('adds an object on the current layer', () => {
    const { batch } = setup();
    fireEvent.click(button('Add object'));
    const input = field('New object name');
    fireEvent.change(input, { target: { value: 'Branch' } });
    fireEvent.submit(input.form!);
    expect(batch()).toEqual([{ op: 'addObject', name: 'Branch', layers: ['logical'] }]);
  });

  it('edits object properties, layers and physicalization', () => {
    const { batch, posted } = setup();
    selectObject('Customer');
    expect(screen.getByRole('complementary', { name: 'Properties of object Customer' })).toBeTruthy();
    expect(screen.getByText('Key: Customer number')).toBeTruthy(); // read-only, from Key: Primary (D67)
    type('Grain', 'One row per customer');
    expect(batch()).toEqual([{ op: 'updateObject', id: 'obj_customer', set: { grain: 'One row per customer' } }]);
    type('Name', 'Customer'); // unchanged: no op
    expect(posted).toEqual([]);
    type('Volume estimate', 'lots'); // invalid: no op, error shown
    expect(posted).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Enter a number.');
    fireEvent.click(screen.getByRole('checkbox', { name: 'conceptual' }));
    expect(batch()).toEqual([{ op: 'setLayers', id: 'obj_customer', layers: ['conceptual', 'logical'] }]);
    expect(field('Keep history').value).toBe('scd2'); // Customer keeps history (D68)
    fireEvent.change(field('Keep history'), { target: { value: '' } }); // Keep history: No
    expect(batch()).toEqual([{ op: 'setPhysicalization', target: 'obj_customer', physicalization: { pattern: '1:1' } }]);
    type('Parameters (JSON)', '{"partitionBy":[]}'); // a params edit keeps history
    expect(batch()).toEqual([{ op: 'setPhysicalization', target: 'obj_customer', physicalization: { history: 'scd2', pattern: '1:1', params: { partitionBy: [] } } }]);
    fireEvent.change(field('Pattern'), { target: { value: '' } });
    expect(batch()).toEqual([{ op: 'setPhysicalization', target: 'obj_customer', physicalization: null }]);
  });

  // #206: Conceptual hides the Advanced section; what it holds stays in the model.
  it('hides Advanced on the conceptual layer, and an edit there leaves its fields alone', () => {
    const doc = structuredClone(exampleModel('customer'));
    const customer = doc.objects.find((o) => o.id === 'obj_customer')!;
    Object.assign(customer, { layers: ['conceptual', 'logical'], grain: 'One row per customer', temporalPattern: 'event', volumeEstimate: 5 });
    const { batch } = setup(doc, 'conceptual');
    selectObject('Customer');
    for (const label of ['Grain', 'Keep history', 'Pattern']) expect(screen.queryByLabelText(label), label).toBeNull();
    expect(screen.queryByText('Advanced')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'logical' })).toBeTruthy();
    type('Description', 'Someone who borrows');
    const ops = batch();
    expect(ops).toEqual([{ op: 'updateObject', id: 'obj_customer', set: { description: 'Someone who borrows' } }]);
    expect(apply(doc, ops).objects.find((o) => o.id === 'obj_customer')).toEqual({ ...customer, description: 'Someone who borrows' });
  });

  it.each([
    ['object', 'obj_customer', '/objects/0/rules/0/expr', 'Rules (JSON)'],
    ['attribute', 'att_email', '/objects/0/attributes/1/derivation', 'Derivation (JSON)'],
    ['relationship', 'rel_customer_address', '/relationships/0/physicalization/params', 'Pattern'],
  ] as const)('shows Advanced, open, on the conceptual layer when an error is inside it (%s)', (kind, id, path, label) => {
    const doc = structuredClone(exampleModel('customer'));
    doc.objects.sort((a, b) => Number(b.id === 'obj_customer') - Number(a.id === 'obj_customer'));
    const attrs = doc.objects[0]!.attributes;
    attrs.splice(1, 0, ...attrs.splice(attrs.findIndex((a) => a.id === 'att_email'), 1));
    doc.relationships.sort((a, b) => Number(b.id === 'rel_customer_address') - Number(a.id === 'rel_customer_address'));
    const ui = (diagnostics: Diagnostic[]) => <PropertiesPanel doc={doc} selection={{ kind, id }} select={() => {}} emit={() => {}} diagnostics={diagnostics} layer="conceptual" />;
    const { rerender } = render(ui([]));
    expect(screen.queryByLabelText(label)).toBeNull();
    rerender(ui([{ code: 'REF_NOT_FOUND', severity: 'error', path, objectId: id, message: 'x' } as Diagnostic]));
    expect(field(label).closest('details')!.open).toBe(true);
  });

  it('has one Keep history field, outside Physicalization, that adds the version columns and leaves the temporalPattern note alone (#256)', () => {
    const doc = structuredClone(exampleModel('customer'));
    const customer = doc.objects.find((o) => o.id === 'obj_customer')!;
    customer.temporalPattern = 'event';
    delete customer.physicalization;
    const columns = (d: ModelDoc) => physicalize(d).physical.find((t) => t.name === 'customer')!.columns.map((c) => c.name);
    expect(columns(doc)).not.toContain('valid_from');

    const { batch } = setup(doc);
    selectObject('Customer');
    expect(screen.getAllByLabelText(/history/i, { selector: 'select' })).toEqual([field('Keep history')]);
    expect(field('Keep history').closest('[aria-label="Physicalization"]')).toBeNull();
    expect([...(field('Keep history') as unknown as HTMLSelectElement).options].map((o) => o.text)).toEqual(['No', 'Keep every version (SCD2)']);
    expect(field('Keep history').value).toBe(''); // the note says nothing about the table
    fireEvent.change(field('Keep history'), { target: { value: 'scd2' } });
    const on = apply(doc, batch());
    expect(on.objects.find((o) => o.id === 'obj_customer')).toEqual({ ...customer, physicalization: { pattern: '1:1', history: 'scd2' } });
    expect(columns(on)).toEqual(expect.arrayContaining(['valid_from', 'valid_to', 'is_current']));

    cleanup();
    const again = setup(on);
    selectObject('Customer');
    fireEvent.change(field('Keep history'), { target: { value: '' } });
    expect(apply(on, again.batch()).objects.find((o) => o.id === 'obj_customer')).toEqual({ ...customer, physicalization: { pattern: '1:1' } });
  });

  it('adds and deletes attributes, and lists them with their types', () => {
    const { batch } = setup();
    selectObject('Customer');
    fireEvent.change(field('New attribute name'), { target: { value: 'Segment' } });
    fireEvent.change(field('New attribute type'), { target: { value: 'integer' } });
    fireEvent.click(button('Add attribute'));
    expect(batch()).toEqual([{ op: 'addAttribute', objectId: 'obj_customer', name: 'Segment', logicalType: 'integer' }]);
    const list = screen.getByRole('region', { name: 'Attributes' });
    expect([...list.querySelectorAll('li')].slice(0, 2).map((li) => [li.querySelector('button')!.textContent, li.querySelector('.stc-row-type')!.textContent])).toEqual([
      ['Customer number', 'string(12)'],
      ['Full name', 'string'],
    ]);
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull(); // rows move on the box (#308)
    fireEvent.click(button('Delete Email'));
    expect(batch()).toEqual([{ op: 'removeAttribute', id: 'att_email' }]);
  });

  it('adds typed lines as one batch; a type on a line wins over the dropdown, which then resets (#215)', () => {
    const { batch, posted } = setup();
    selectObject('Customer');
    const box = field('New attribute name');
    expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe('due_date: date sets the type, loan_number* a key.');
    fireEvent.change(box, { target: { value: 'Loan number*: string(16)\nDue date: date\n\nPrincipal' } });
    fireEvent.change(field('New attribute type'), { target: { value: 'decimal' } });
    fireEvent.change(field('New attribute precision'), { target: { value: '10' } });
    expect(fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })).toBe(true); // a new line
    expect(posted).toEqual([]);
    fireEvent.keyDown(box, { key: 'Enter' });
    const add = { op: 'addAttribute', objectId: 'obj_customer' };
    expect(batch()).toEqual([
      { ...add, name: 'Loan number', logicalType: 'string', fields: { length: 16, keyRole: 'primary' } },
      { ...add, name: 'Due date', logicalType: 'date' },
      { ...add, name: 'Principal', logicalType: 'decimal', fields: { precision: 10, scale: 2 } },
    ]);
    expect([box.value, field('New attribute type').value]).toEqual(['', 'string']);
    fireEvent.change(field('New attribute type'), { target: { value: 'decimal' } });
    expect(field('New attribute precision').value).toBe('18');
  });

  it('adds nothing while a line has an unknown type: says which line, and keeps the text (#215)', () => {
    const { posted } = setup();
    selectObject('Customer');
    const box = field('New attribute name');
    fireEvent.change(box, { target: { value: 'Due date: date\nAmount: money' } });
    fireEvent.click(button('Add attribute'));
    expect(posted).toEqual([]);
    expect(box.value).toBe('Due date: date\nAmount: money');
    expect(screen.getByText(/^Line 2: "money" is not a type\. Use string, integer/)).toBeTruthy();
    expect(box.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(box, { target: { value: 'Amount: decimal' } });
    expect(screen.queryByText(/is not a type/)).toBeNull();
  });

  it('sets attribute type, key, nullability and VVL from the selected row', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.vvls = [{ id: 'vvl_country', name: 'Country', values: [{ code: 'GB' }] }];
    const { batch } = setup(doc);
    fireEvent.doubleClick(screen.getByText('Birth date', { selector: '.stc-row-name' }).closest('button')!);
    expect(screen.getByRole('complementary', { name: 'Properties of attribute Birth date' })).toBeTruthy();
    fireEvent.change(field('Type'), { target: { value: 'timestamp' } });
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', set: { logicalType: 'timestamp' } }]);
    expect([...(field('Key') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['(none)', 'Primary (business key)', 'Alternate']);
    fireEvent.change(field('Key'), { target: { value: 'alternate' } });
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', set: { keyRole: 'alternate' } }]);
    fireEvent.click(field('Required'));
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', set: { nullable: false } }]);
    fireEvent.change(field('Code list'), { target: { value: 'vvl_country' } });
    expect(batch()).toEqual([{ op: 'assignVvl', attributeId: 'att_birth_date', vvlRef: 'vvl_country' }]);
    type('Applicable when (JSON)', '{"op":"isNull","arg":{"attr":"att_birth_date"}}');
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', set: { applicableWhen: { op: 'isNull', arg: { attr: 'att_birth_date' } } } }]);
  });

  // #313: a tick box over the stored `nullable` and `unique`. Whatever is stored, unticking unsets it and showing it changes nothing.
  it.each([
    ['a plain attribute', {}, false, { set: { nullable: false } }],
    ['one stored as not empty', { nullable: false }, true, { unset: ['nullable'] }],
    ['one stored as may be empty', { nullable: true }, false, { set: { nullable: false } }],
    ['a key attribute stored as may be empty', { keyRole: 'primary', nullable: true }, false, { unset: ['nullable'] }],
  ] as const)('Required: %s', (_, fields, ticked, change) => {
    const doc = structuredClone(exampleModel('customer'));
    const a = doc.objects.flatMap((o) => o.attributes).find((x) => x.id === 'att_birth_date')!;
    Object.assign(a, fields);
    const { batch } = setup(doc);
    fireEvent.doubleClick(screen.getByText('Birth date', { selector: '.stc-row-name' }).closest('button')!);
    expect((field('Required') as HTMLInputElement).checked).toBe(ticked);
    fireEvent.click(field('Required'));
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', ...change }]);
  });

  it('Required is ticked and fixed on a key attribute, and says why', () => {
    const { posted } = setup();
    fireEvent.doubleClick(screen.getByText('Customer number', { selector: '.stc-row-name' }).closest('button')!);
    const box = field('Required') as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([true, true]);
    expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe('Part of the key, so always required.');
    expect(posted).toEqual([]);
  });

  it('Unique: unticked is not set, also when false is stored', () => {
    const doc = structuredClone(exampleModel('customer'));
    const a = doc.objects.flatMap((o) => o.attributes).find((x) => x.id === 'att_birth_date')!;
    a.unique = false;
    const first = setup(doc);
    fireEvent.doubleClick(screen.getByText('Birth date', { selector: '.stc-row-name' }).closest('button')!);
    expect((field('Unique') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(field('Unique'));
    expect(first.batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', set: { unique: true } }]);
    cleanup();
    a.unique = true;
    const { batch } = setup(doc);
    fireEvent.doubleClick(screen.getByText('Birth date', { selector: '.stc-row-name' }).closest('button')!);
    fireEvent.click(field('Unique'));
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_birth_date', unset: ['unique'] }]);
  });

  // #114: decimal needs precision and scale, other types forbid them, and only string allows length (model schema).
  it('adds a decimal with precision and scale in the same op, prefilled 18,2', () => {
    const { batch } = setup();
    selectObject('Customer');
    expect(screen.queryByLabelText('New attribute precision')).toBeNull();
    fireEvent.change(field('New attribute name'), { target: { value: 'Balance' } });
    fireEvent.change(field('New attribute type'), { target: { value: 'decimal' } });
    expect([field('New attribute precision').value, field('New attribute scale').value]).toEqual(['18', '2']);
    fireEvent.change(field('New attribute scale'), { target: { value: '4' } });
    fireEvent.click(button('Add attribute'));
    expect(batch()).toEqual([{ op: 'addAttribute', objectId: 'obj_customer', name: 'Balance', logicalType: 'decimal', fields: { precision: 18, scale: 4 } }]);
  });

  it('a type change sets or unsets length, precision and scale in one op, and shows only the fields that apply', () => {
    const { batch } = setup();
    fireEvent.doubleClick(screen.getByText('Email', { selector: '.stc-row-name' }).closest('button')!);
    expect([screen.queryByLabelText('Length'), screen.queryByLabelText('Precision'), screen.queryByLabelText('Scale')].map(Boolean)).toEqual([true, false, false]);
    fireEvent.change(field('Type'), { target: { value: 'decimal' } });
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_email', set: { logicalType: 'decimal', precision: 18, scale: 2 }, unset: ['length'] }]);
    fireEvent.change(field('Type'), { target: { value: 'binary' } });
    expect(batch()).toEqual([{ op: 'updateAttribute', id: 'att_email', set: { logicalType: 'binary' }, unset: ['length'] }]);
  });

  it('setType keeps existing precision and scale, and leaving decimal unsets them', () => {
    const a = { id: 'att_x', precision: 10, scale: 3 };
    expect(edit.setType({ id: 'att_x' }, 'decimal')).toEqual([{ op: 'updateAttribute', id: 'att_x', set: { logicalType: 'decimal', precision: 18, scale: 2 } }]);
    expect(edit.setType(a, 'decimal')).toEqual([{ op: 'updateAttribute', id: 'att_x', set: { logicalType: 'decimal', precision: 10, scale: 3 } }]);
    expect(edit.setType(a, 'string')).toEqual([{ op: 'updateAttribute', id: 'att_x', set: { logicalType: 'string' }, unset: ['precision', 'scale'] }]);
  });

  it('a SCHEMA_INVALID rejection names the element and field in plain words, keeping the code', () => {
    const doc = exampleModel('customer');
    const posted: CanvasToHost[] = [];
    const state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false };
    const rejected = [{ code: 'SCHEMA_INVALID' as const, severity: 'error' as const, path: '/objects/1/attributes/3', objectId: 'att_email', message: "must have required property 'precision'" }];
    render(<Canvas state={state} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} rejected={rejected} />);
    const text = screen.getByRole('alert').textContent;
    expect(text).toContain('SCHEMA_INVALID');
    expect(text).toContain('Email (in Customer): set Precision.');
  });

  it('offers local and imported VVLs in the picker', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.vvls = [{ id: 'vvl_segment', name: 'Segment', values: [] }];
    setup(doc);
    fireEvent.doubleClick(screen.getByText('Country', { selector: '.stc-row-name' }).closest('button')!);
    const values = [...(field('Code list') as HTMLSelectElement).options].map((o) => o.value);
    expect(values).toEqual(['', 'vvl_segment', ...doc.imports.flatMap((i) => i.vvls.map((v) => `${i.model}:${v}`))]);
  });

  it('sets relationship cardinality, optionality and physicalization', () => {
    const { batch } = setup();
    selectObject('Customer');
    fireEvent.click(button('Customer address'));
    fireEvent.change(field('How many Customer each Address belongs to'), { target: { value: 'exactly one' } });
    expect(batch()).toEqual([{ op: 'updateRelationship', id: 'rel_customer_address', set: { cardinality: '1:N', toOptional: false } }]);
    fireEvent.change(field('How many Address each Customer has'), { target: { value: 'zero or more' } });
    expect(batch()).toEqual([{ op: 'updateRelationship', id: 'rel_customer_address', set: { fromOptional: true } }]);
    type('Parameters (JSON)', '{"tableName":"cust_addr"}');
    expect(batch()).toEqual([
      { op: 'setPhysicalization', target: 'rel_customer_address', physicalization: { pattern: 'bridge', params: { tableName: 'cust_addr' } } },
    ]);
    fireEvent.click(button('Delete relationship'));
    expect(batch()).toEqual([{ op: 'removeRelationship', id: 'rel_customer_address' }]);
  });

  it('deletes an object with the relationships and diagram placements that would block it', () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_address', x: 0, y: 0 }, { ref: 'obj_customer', x: 400, y: 0 }] }];
    const { batch } = setup(doc);
    selectObject('Address');
    fireEvent.click(button('Delete object'));
    expect(batch()).toEqual([
      { op: 'removeRelationship', id: 'rel_customer_address' },
      { op: 'setLayout', diagramId: 'dgm_main', nodes: [{ ref: 'obj_customer', x: 400, y: 0 }] },
      { op: 'removeObject', id: 'obj_address' },
    ]);
  });

  it('Delete on a focused attribute row removes that attribute; keys typed in the panel trigger no shortcut', () => {
    const { batch, posted } = setup();
    fireEvent.keyDown(screen.getByText('Email', { selector: '.stc-row-name' }).closest('button')!, { key: 'Delete' });
    expect(batch()).toEqual([{ op: 'removeAttribute', id: 'att_email' }]);
    selectObject('Customer');
    fireEvent.keyDown(button('Delete object'), { key: 'Backspace' });
    fireEvent.keyDown(button('Delete object'), { key: 'a' });
    expect(posted).toEqual([]);
  });

  it('the physical layer has no properties panel or add form', () => {
    const { posted } = setup(exampleModel('customer'), 'physical');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add object' })).toBeNull();
    expect(posted).toEqual([]);
  });
});

describe('long text and JSON fields (#119)', () => {
  it('Description is a growing text box: Enter commits, Shift+Enter does not', () => {
    const { batch, posted } = setup();
    selectObject('Customer');
    const el = field('Description');
    expect(el.tagName).toBe('TEXTAREA');
    fireEvent.change(el, { target: { value: 'A party that borrows.' } });
    fireEvent.keyDown(el, { key: 'Enter', shiftKey: true });
    expect(posted).toEqual([]);
    fireEvent.keyDown(el, { key: 'Enter' });
    fireEvent.blur(el); // jsdom's blur() does not fire the handler
    expect(batch()).toEqual([{ op: 'updateObject', id: 'obj_customer', set: { description: 'A party that borrows.' } }]);
  });

  it('every JSON field shows a worked example that core accepts', () => {
    let doc = structuredClone(exampleModel('product'));
    doc.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: '1:1' }; // Parameters show once a pattern is set
    setup(doc);
    const example = (label: string): unknown => JSON.parse((field(label) as HTMLTextAreaElement).placeholder.replace(/^e\.g\. /, ''));
    selectObject('Loan');
    const ops: ModelOpBatch = [
      { op: 'updateObject', id: 'obj_loan', set: { rules: example('Rules (JSON)') as never } },
      { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', params: example('Parameters (JSON)') as never } },
    ];
    fireEvent.click(screen.getByText('Principal', { selector: '.stc-row-name' }).closest('button')!);
    for (const [key, label] of [['distribution', 'Distribution hints (JSON)'], ['applicableWhen', 'Applicable when (JSON)'], ['derivation', 'Derivation (JSON)']] as const)
      ops.push({ op: 'updateAttribute', id: 'att_principal', set: { [key]: example(label) } });
    fireEvent.click(button('Back to Loan'));
    fireEvent.click(button('Account loans'));
    ops.push({ op: 'setPhysicalization', target: 'rel_account_loans', physicalization: { params: example('Parameters (JSON)') as never } });
    for (const op of ops) doc = apply(doc, [op]);
  });
});

describe('op builders', () => {
  const doc = (): ModelDoc => {
    const d = structuredClone(exampleModel('customer'));
    d.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 400, y: 200 }] }];
    return d;
  };
  it('connecting two objects adds a 1:N relationship that core accepts, the parent on the one side and required', () => {
    const d = exampleModel('customer');
    const ops = edit.connect(d, { object: 'obj_address' }, { object: 'obj_customer' });
    expect(ops).toEqual([
      { op: 'addRelationship', id: 'rel_address_customer', name: 'Address Customer', from: 'obj_customer', to: 'obj_address', cardinality: '1:N', fromOptional: true, toOptional: false },
    ]);
    expect(apply(d, ops).relationships).toHaveLength(d.relationships.length + 1);
  });

  it('parseAttributes reads the shorthand, and types as rows show them (#215)', () => {
    const one = (text: string) => {
      const r = edit.parseAttributes(text);
      return r.problems[0] ?? r.attributes[0];
    };
    expect(one('due_date: date')).toEqual({ name: 'due_date', logicalType: 'date', fields: {} });
    expect(one(' loan_number * ')).toEqual({ name: 'loan_number', fields: { keyRole: 'primary' } });
    expect(one('Loan number*:STRING( 16 )')).toEqual({ name: 'Loan number', logicalType: 'string', fields: { length: 16, keyRole: 'primary' } });
    expect(one('a: b: date')).toEqual({ name: 'a: b', logicalType: 'date', fields: {} });
    expect(one('x: decimal')).toEqual({ name: 'x', logicalType: 'decimal', fields: { precision: 18, scale: 2 } });
    expect(one('x: decimal(10)')).toEqual({ name: 'x', logicalType: 'decimal', fields: { precision: 10, scale: 0 } });
    const types = [...edit.LOGICAL_TYPES.map((logicalType) => ({ logicalType, ...(logicalType === 'decimal' ? { precision: 9, scale: 4 } : {}) })), { logicalType: 'string' as const, length: 3 }];
    for (const { logicalType, ...fields } of types) expect(one(`x: ${typeLabel({ logicalType, ...fields })}`)).toEqual({ name: 'x', logicalType, fields });
    for (const bad of ['money', 'date(3)', 'string(0)', 'string(3,2)', 'decimal(0,0)', 'decimal(18,2', 'string(16)*', 'constructor']) expect(one(`x: ${bad}`)).toContain(`"${bad}" is not a type. Use string, `);
    expect(one('x:')).toMatch(/^there is no type after "x:"\. Use /);
    expect(one('*: date')).toBe('there is no attribute name in "*: date".');
    expect(edit.parseAttributes('a\r\n\r\nb: x\r\n: date').problems.map((p) => p.slice(0, 8))).toEqual(['Line 3: ', 'Line 4: ']);
    expect(edit.parseAttributes(' \n')).toEqual({ attributes: [], problems: [] });
  });

  // D23: no builder can name a physical element.
  it('no builder output targets a tbl_ or col_ id', () => {
    const d = doc();
    const all = [
      edit.addObject('X', 'logical'),
      edit.removeObject(d, 'obj_customer'),
      edit.addAttribute('obj_customer', 'X', 'string'),
      edit.addAttribute('obj_customer', 'X', 'decimal', edit.DECIMAL_DEFAULT),
      edit.setType({ id: 'att_email', length: 254 }, 'decimal'),
      edit.removeAttribute(d, 'att_country'),
      edit.moveAttribute('att_country', 'obj_customer', 0),
      edit.setField('attribute', 'att_country', 'vvlRef', undefined),
      edit.setLayers('obj_customer', ['logical']),
      edit.connect(d, { object: 'obj_customer' }, { object: 'obj_address' }),
      edit.connect(d, { object: 'obj_customer', attr: 'att_email' }, { object: 'obj_address', attr: 'att_address_id' }),
      edit.removeRelationship(d, 'rel_customer_address'),
      edit.setPhysicalization('obj_customer', null),
    ];
    expect(JSON.stringify(all)).not.toMatch(/"(tbl|col)_/);
  });
});

// #115: a declared FK (fkOf) must not block a delete; one batch, and its inverse restores the file.
describe('deletes clear the references that would block them', () => {
  const fkDoc = (): ModelDoc => {
    const d = structuredClone(exampleModel('customer'));
    d.relationships = [{ id: 'rel_customer_address', name: 'Customer address', from: 'obj_customer', to: 'obj_address', cardinality: '1:N' }];
    d.objects.find((o) => o.id === 'obj_address')!.attributes.push({
      id: 'att_customer_number_fk',
      name: 'Customer Number',
      logicalType: 'string',
      fkOf: { relationship: 'rel_customer_address', attr: 'att_customer_number' },
    });
    return apply(d, []);
  };
  /** Applies `ops`, then the inverse core returns for the batch (what undo replays): the file must come back byte-identical. */
  const roundTrip = (d: ModelDoc, ops: ModelOpBatch): ModelDoc => {
    const r = applyText('model', JSON.stringify(d), ops);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const back = applyText('model', r.text, r.inverse);
    if (!back.ok) throw new Error(JSON.stringify(back.errors));
    expect(JSON.parse(back.text)).toEqual(d);
    return JSON.parse(r.text) as ModelDoc;
  };

  it('removeRelationship unsets the fkOf pointing at it first', () => {
    const d = fkDoc();
    const ops = edit.removeRelationship(d, 'rel_customer_address');
    expect(ops).toEqual([
      { op: 'updateAttribute', id: 'att_customer_number_fk', unset: ['fkOf'] },
      { op: 'removeRelationship', id: 'rel_customer_address' },
    ]);
    expect(roundTrip(d, ops).relationships).toHaveLength(0);
  });

  it('removeObject clears fkOf through removeRelationship, on either end', () => {
    for (const id of ['obj_address', 'obj_customer']) {
      const after = roundTrip(fkDoc(), edit.removeObject(fkDoc(), id));
      expect(after.objects.map((o) => o.id)).not.toContain(id);
    }
  });

  it('removeAttribute drops it from fkOf.attr', () => {
    const d = fkDoc();
    const ops = edit.removeAttribute(d, 'att_customer_number');
    expect(ops).toEqual([
      { op: 'updateAttribute', id: 'att_customer_number_fk', set: { fkOf: { relationship: 'rel_customer_address' } } },
      { op: 'removeAttribute', id: 'att_customer_number' },
    ]);
    roundTrip(d, ops);
  });

  it('composite parent key: connect picks the key attribute by name and type or none, and removing one drops the whole fkOf', () => {
    const d = roundTrip(fkDoc(), [
      { op: 'addObject', name: 'Loan', layers: ['logical'] },
      { op: 'addObject', name: 'Fee', layers: ['logical'] },
      ...(['Loan no', 'Branch no'] as const).flatMap((name) => [
        { op: 'addAttribute' as const, objectId: 'obj_loan', name, logicalType: 'string' as const, fields: { keyRole: 'primary' as const } },
        { op: 'addAttribute' as const, objectId: 'obj_fee', name, logicalType: 'string' as const },
      ]),
      { op: 'addAttribute', objectId: 'obj_fee', name: 'Other', logicalType: 'string' },
    ]);
    const matched = edit.connect(d, { object: 'obj_fee', attr: 'att_branch_no_2' }, { object: 'obj_loan' });
    expect(matched[1]).toMatchObject({ op: 'updateAttribute', id: 'att_branch_no_2', set: { fkOf: { attr: 'att_branch_no' } } });
    expect(edit.connect(d, { object: 'obj_fee', attr: 'att_other' }, { object: 'obj_loan' })).toHaveLength(1);
    const ops = edit.removeAttribute(roundTrip(d, matched), 'att_branch_no');
    expect(ops[0]).toEqual({ op: 'updateAttribute', id: 'att_branch_no_2', unset: ['fkOf'] });
  });
});

describe('optionality markers', () => {
  it('draws D58 marks: fromOptional on the to end, toOptional on the from end', () => {
    const d = structuredClone(exampleModel('customer'));
    d.relationships[0] = { ...d.relationships[0]!, fromOptional: true, toOptional: false };
    expect(buildGraph(d, 'logical').edges[0]!.data).toMatchObject({ fromMark: 'mandatory', toMark: 'optional' });
    const { container } = render(
      <Canvas state={{ type: 'state', version: 1, doc: d, diagnostics: [], physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: () => {} }} />,
    );
    expect(container.querySelector('marker#stc-many-optional')).not.toBeNull();
    expect(container.querySelector('marker#stc-one-mandatory')).not.toBeNull();
  });
});

describe('subtypes (#147, plain words #152)', () => {
  /** Product (Account, Loan) with `ops` applied by core, plus Branch so a cycle can be ruled out further down a chain. */
  const product = (...ops: ModelOpBatch) => apply(exampleModel('product'), [{ op: 'addObject', name: 'Branch', layers: ['logical'] }, ...ops]);
  const subtype = (sup: string): ModelOpBatch => [{ op: 'updateObject', id: 'obj_loan', set: { supertype: sup } }];
  const options = (label: string) => [...(field(label) as HTMLSelectElement).options].map((o) => o.text);
  const patterns = () => [...screen.getByRole('region', { name: 'Physicalization' }).querySelector('select')!.options].map((o) => o.text);

  const split = edit.setPhysicalization('obj_account', { pattern: 'subtype.split' });

  it('"Is a kind of" sets only the supertype: a table per kind is the default (D78)', () => {
    const { batch } = setup(product());
    selectObject('Loan');
    expect(options('Is a kind of')).toEqual(['Nothing (standalone)', 'Account', 'Branch']); // never itself
    fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
    expect(batch()).toEqual(subtype('obj_account')); // batch() also checks core accepts it
    cleanup();
    const again = setup(product(...subtype('obj_account')));
    selectObject('Loan');
    expect(field('Is a kind of').value).toBe('obj_account');
    fireEvent.change(field('Is a kind of'), { target: { value: '' } });
    expect(again.batch()).toEqual([{ op: 'updateObject', id: 'obj_loan', unset: ['supertype'] }]);
  });

  it("keeps the parent's 1:1 params when defaulting it, and leaves a parent that already stores kinds alone", () => {
    const params = { partitionBy: ['att_account_number'] };
    const { batch } = setup(product(...edit.setPhysicalization('obj_account', { pattern: '1:1', params })));
    selectObject('Loan');
    fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
    expect(batch()).toEqual([...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.split', params })]);
    cleanup();
    const rolled = setup(product(...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' }), { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_account' } }));
    selectObject('Loan');
    fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
    expect(rolled.batch()).toEqual(subtype('obj_account'));
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    // 1:1 on a parent that has kinds is the user's own choice (D78).
    const apart = setup(product(...edit.setPhysicalization('obj_account', { pattern: '1:1' }), { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_account' } }));
    selectObject('Loan');
    fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
    expect(apart.batch()).toEqual(subtype('obj_account'));
  });

  it('a parent with kinds and no pattern shows its default, and history or params write that pattern, not 1:1 (D78)', () => {
    const { batch } = setup(product(...subtype('obj_account')));
    selectObject('Account');
    const picker = () => screen.getByRole('region', { name: 'Physicalization' }).querySelector('select')!;
    expect(picker().selectedOptions[0]!.text).toBe('Default: a table per kind');
    type('Table name', 'accounts');
    expect(batch()).toEqual(edit.setPhysicalization('obj_account', { pattern: 'subtype.split', params: { tableName: 'accounts' } }));
    cleanup();
    const kept = setup(product(...subtype('obj_account')));
    selectObject('Account');
    fireEvent.change(field('Keep history'), { target: { value: 'scd2' } });
    expect(kept.batch()).toEqual(edit.setPhysicalization('obj_account', { pattern: 'subtype.split', history: 'scd2' }));
    cleanup();
    // Back to the default: unset, or the same pattern spelled out while history needs one.
    const apart = setup(product(...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: '1:1', history: 'scd2' })));
    selectObject('Account');
    fireEvent.change(picker(), { target: { value: '' } });
    expect(apart.batch()).toEqual(edit.setPhysicalization('obj_account', { pattern: 'subtype.split', history: 'scd2' }));
    cleanup();
    const plain = setup(product(...subtype('obj_account'), ...split));
    selectObject('Account');
    fireEvent.change(picker(), { target: { value: '' } });
    expect(plain.batch()).toEqual(edit.setPhysicalization('obj_account', null));
  });

  it('an object without columns says what to add in plain words (D78)', () => {
    const text = (doc: ModelDoc) => plainText(doc, physicalize(doc).diagnostics.find((d) => d.code === 'TABLE_NO_COLUMNS')!);
    expect(text(product())).toBe('Branch has no attributes, so its table would have no columns. Add an attribute, or if it is a kind of another object, choose that in "Is a kind of".');
    expect(text(product(...edit.setPhysicalization('obj_account', { pattern: '1:1' }), { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_account' } }))).toBe(
      'Branch has no attributes, so its table would have no columns. Add an attribute, or set Pattern on Account to "Store kinds as: a table per kind", so Branch gets its key.',
    );
  });

  it("a parent that starts to keep history stays in its child's key, in one batch: its own setting, a kind of such an object, another pattern (#296)", () => {
    const link = 'rel_branch_visit';
    const visits: ModelOpBatch = [
      { op: 'addObject', name: 'Visit', layers: ['logical'] },
      { op: 'addAttribute', objectId: 'obj_visit', name: 'Visit no', logicalType: 'integer', fields: { keyRole: 'primary' } },
      { op: 'addRelationship', id: link, name: 'gets', from: 'obj_branch', to: 'obj_visit', cardinality: '1:N' },
    ];
    const code: ModelOpBatch = [{ op: 'addAttribute', objectId: 'obj_branch', name: 'Branch Code', logicalType: 'string', fields: { keyRole: 'primary' } }];
    const kept = (pattern: '1:1' | 'subtype.split' | 'subtype.rollup') => edit.setPhysicalization('obj_account', { pattern, history: 'scd2' });
    const byKey = { params: { fkReferences: 'businessKey' } };
    const cases: [ModelOpBatch, string, string, string, object | undefined][] = [
      [code, 'Branch', 'Keep history', 'scd2', byKey],
      // A kind's own table has one row per key, so its key is referenced anyway: Account's, no longer its own.
      [[...code, ...kept('1:1')], 'Branch', 'Is a kind of', 'obj_account', undefined],
      [[{ op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_account' } }, ...kept('subtype.split')], 'Account', 'Pattern', 'subtype.rollup', byKey],
    ];
    for (const [ops, name, label, value, references] of cases) {
      const plain = product(...ops, ...visits);
      const doc = apply(plain, setIdentifying(plain, link, true) as ModelOpBatch);
      const { batch } = setup(doc);
      selectObject(name);
      fireEvent.change(field(label), { target: { value } });
      const posted = batch();
      expect(posted.length, label).toBeGreaterThan(1);
      const after = apply(doc, posted);
      expect(fkMappings(after).get(link)!.identifying, label).toBe('yes');
      expect(after.relationships.find((r) => r.id === link)!.physicalization, label).toEqual(references);
      expect(physicalize(after).diagnostics.filter((d) => d.severity === 'error'), label).toEqual([]);
      cleanup();
    }
  });

  describe('the root a kind leaves stops storing kinds once it has none (#224)', () => {
    /** Loan's panel on a live model: each pick is one batch, applied by core as the host would. */
    const live = (start: ModelDoc) => {
      let doc = start;
      const posted: CanvasToHost[] = [];
      const ui = () => (
        <Canvas state={{ type: 'state', version: 7, doc, diagnostics: [], physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />
      );
      const { rerender } = render(ui());
      selectObject('Loan');
      return (value: string) => {
        fireEvent.change(field('Is a kind of'), { target: { value } });
        const batches = posted.splice(0).flatMap((m) => (m.type === 'ops' ? [m.ops] : []));
        expect(batches).toHaveLength(1);
        doc = apply(doc, batches[0]!);
        rerender(ui());
        return doc;
      };
    };
    const phys = (doc: ModelDoc, id: string) => doc.objects.find((o) => o.id === id)!.physicalization;
    const errors = (doc: ModelDoc) => physicalize(doc).diagnostics.filter((d) => d.severity === 'error');

    it('kind of Account, then Branch, then nothing: neither keeps a subtype pattern and Physicalize succeeds', () => {
      const key: ModelOpBatch = [{ op: 'addAttribute', objectId: 'obj_branch', name: 'Branch Code', logicalType: 'string', fields: { keyRole: 'primary' } }];
      const pick = live(product(...key));
      expect(phys(pick('obj_account'), 'obj_account')).toBeUndefined();
      const moved = pick('obj_branch');
      expect(phys(moved, 'obj_account')).toBeUndefined();
      expect(phys(moved, 'obj_branch')).toBeUndefined();
      expect(physicalize(moved).physical.find((t) => t.realizes[0] === 'obj_loan')!.generatedBy.pattern).toBe('subtype.split');
      const alone = pick('');
      expect(phys(alone, 'obj_account')).toBeUndefined();
      expect(phys(alone, 'obj_branch')).toBeUndefined();
      expect(errors(alone)).toEqual([]);
    });

    it('keeps params and history on 1:1 when the gesture set the pattern', () => {
      const own = { pattern: '1:1' as const, history: 'scd2' as const, params: { partitionBy: ['att_account_number'] } };
      const pick = live(product(...edit.setPhysicalization('obj_account', own)));
      expect(phys(pick('obj_account'), 'obj_account')).toEqual({ ...own, pattern: 'subtype.split' });
      expect(phys(pick(''), 'obj_account')).toEqual(own);
    });

    it("leaves the user's own pattern with params, and a root that still has kinds, alone", () => {
      const unset: ModelOpBatch = [{ op: 'updateObject', id: 'obj_loan', unset: ['supertype'] }];
      const mine = setup(product(...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup', params: { discriminatorColumn: 'account_kind' } })));
      selectObject('Loan');
      fireEvent.change(field('Is a kind of'), { target: { value: '' } });
      expect(mine.batch()).toEqual(unset);
      cleanup();
      const sibling = setup(product(...subtype('obj_account'), ...split, { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_account' } }));
      selectObject('Loan');
      fireEvent.change(field('Is a kind of'), { target: { value: '' } });
      expect(sibling.batch()).toEqual(unset);
    });

    it('reverts the root, not the direct parent, and only when the whole tree is empty', () => {
      // Account -> Loan -> Branch. Branch leaving keeps Loan; Loan leaving takes Branch along.
      const doc = product(...subtype('obj_account'), ...split, { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_loan' } });
      const low = setup(doc);
      selectObject('Branch');
      fireEvent.change(field('Is a kind of'), { target: { value: '' } });
      expect(low.batch()).toEqual([{ op: 'updateObject', id: 'obj_branch', unset: ['supertype'] }]);
      cleanup();
      const mid = setup(doc);
      selectObject('Loan');
      fireEvent.change(field('Is a kind of'), { target: { value: '' } });
      expect(mid.batch()).toEqual([{ op: 'updateObject', id: 'obj_loan', unset: ['supertype'] }, ...edit.setPhysicalization('obj_account', null)]);
    });
  });

  describe('the "now stores its kinds" notice waits for the model core returns (#164)', () => {
    const notice = "Account now stores its kinds as a table per kind. Change it in Account's settings.";
    /** Loan's panel after "Is a kind of Account"; `next` re-renders with a new state, as the host's reply would. */
    const pick = () => {
      const doc = product();
      const posted: CanvasToHost[] = [];
      const ui = (d: ModelDoc, version: number, rejected?: StateMessage['diagnostics']) => (
        <Canvas state={{ type: 'state', version, doc: d, diagnostics: [], physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} rejected={rejected} />
      );
      const { rerender } = render(ui(doc, 7));
      selectObject('Loan');
      fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
      expect(screen.queryByRole('status')).toBeNull(); // not before core answers
      const m = posted.find((x) => x.type === 'ops')!;
      return { doc, ops: m.type === 'ops' ? m.ops : [], next: (d: ModelDoc, rejected?: StateMessage['diagnostics']) => rerender(ui(d, 8, rejected)) };
    };

    it('an accepted batch shows the notice', () => {
      const { doc, ops, next } = pick();
      next(apply(doc, ops));
      expect(screen.getByRole('status').textContent).toBe(notice);
    });

    it('a rejected batch shows no notice', () => {
      const { doc, next } = pick();
      next(doc, [{ code: 'SUPERTYPE_INVALID', severity: 'error', path: '/objects/1/supertype', objectId: 'obj_loan', message: 'rejected' }]);
      expect(screen.getByRole('alert').textContent).toContain('The last change was rejected.');
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('a kind with its own pattern shows the warning and a reset that unsets it (#164)', () => {
    // Loan's header also carries its problem badge.
    const selectLoan = () => fireEvent.doubleClick([...document.querySelectorAll('.stc-node-header')].find((e) => e.textContent!.startsWith('Loan'))!);
    const doc = structuredClone(product(...subtype('obj_account'), ...split));
    doc.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: 'subtype.rollup' }; // hand-edited: core rejects it as an op
    const diagnostics = physicalize(doc).diagnostics;
    expect(diagnostics.some((d) => d.objectId === 'obj_loan' && d.code === 'PHYS_PARAM_INVALID')).toBe(true);
    const posted: CanvasToHost[] = [];
    render(<Canvas state={{ type: 'state', version: 7, doc, diagnostics, physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
    selectLoan();
    const phys = screen.getByRole('region', { name: 'Physicalization' });
    expect(phys.textContent).toContain("Loan is a kind of Account, so Account's settings decide how it is stored; it cannot have its own pattern.");
    expect([...phys.querySelectorAll('label')].some((l) => l.textContent === 'Pattern')).toBe(false); // picker stays hidden
    fireEvent.click(button('Reset to stored with Account'));
    const ops = posted.filter((m) => m.type === 'ops').map((m) => (m.type === 'ops' ? m.ops : []));
    expect(ops).toEqual([edit.setPhysicalization('obj_loan', null)]);
    expect(physicalize(apply(doc, ops[0]!)).diagnostics.filter((d) => d.objectId === 'obj_loan' && d.code === 'PHYS_PARAM_INVALID')).toEqual([]);
    cleanup();
    // With params, the reset keeps them under 1:1.
    const withParams = structuredClone(doc);
    withParams.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: 'subtype.rollup', params: { tableName: 'loan_t' } };
    const again: CanvasToHost[] = [];
    render(<Canvas state={{ type: 'state', version: 7, doc: withParams, diagnostics: physicalize(withParams).diagnostics, physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void again.push(m) }} />);
    selectLoan();
    fireEvent.click(button('Reset to stored with Account'));
    expect(again.filter((m) => m.type === 'ops').map((m) => (m.type === 'ops' ? m.ops : []))).toEqual([edit.setPhysicalization('obj_loan', { pattern: '1:1', params: { tableName: 'loan_t' } })]);
  });

  it('a parent that keeps history defaults to a table per kind and keeps its history (D68, #156)', () => {
    const { batch } = setup(product(...edit.setPhysicalization('obj_account', { pattern: '1:1', history: 'scd2' })));
    selectObject('Loan');
    fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
    expect(batch()).toEqual([...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.split', history: 'scd2' })]);
  });

  describe('History on any object D68 allows (#156)', () => {
    const history = () => screen.queryByLabelText('Keep history') as HTMLSelectElement | null;
    const keep = (id: string, pattern: 'subtype.rollup' | 'subtype.split' | '1:1') => edit.setPhysicalization(id, { pattern, history: 'scd2' });

    it('a supertype under either "Store kinds as" keeps history, and a params edit keeps it', () => {
      for (const pattern of ['subtype.rollup', 'subtype.split'] as const) {
        const { batch } = setup(product(...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern })));
        selectObject('Account');
        fireEvent.change(history()!, { target: { value: 'scd2' } });
        expect(batch()).toEqual(keep('obj_account', pattern));
        cleanup();
      }
    });

    it('a kind stored as a table per kind sets its own history, and its history column names show only while on', () => {
      const { batch } = setup(product(...subtype('obj_account'), ...split));
      selectObject('Loan');
      expect(history()!.value).toBe('');
      expect(screen.queryByRole('group', { name: 'History column names' })).toBeNull();
      fireEvent.change(history()!, { target: { value: 'scd2' } });
      expect(batch()).toEqual(keep('obj_loan', '1:1'));
      cleanup();
      const on = setup(product(...subtype('obj_account'), ...split, ...keep('obj_loan', '1:1')));
      selectObject('Loan');
      expect(screen.getByRole('group', { name: 'History column names' })).toBeTruthy();
      fireEvent.change(history()!, { target: { value: '' } });
      expect(on.batch()).toEqual(edit.setPhysicalization('obj_loan', { pattern: '1:1' }));
    });

    it("a rolled-up kind has no History control and points to the supertype's; one set anyway stays so it can be turned off", () => {
      const rollup = edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' });
      setup(product(...subtype('obj_account'), ...rollup));
      selectObject('Loan');
      expect(history()).toBeNull();
      expect(screen.getByRole('region', { name: 'Physicalization' }).textContent).toContain("Its history follows Account's Keep history setting.");
      cleanup();
      const { batch } = setup(product(...subtype('obj_account'), ...rollup, ...keep('obj_loan', '1:1')));
      selectObject('Loan');
      fireEvent.change(history()!, { target: { value: '' } });
      expect(batch()).toEqual(edit.setPhysicalization('obj_loan', { pattern: '1:1' }));
    });

    it("shows core's PHYS_PARAM_INVALID for a keyless versioned split supertype once, at the key, in plain words", () => {
      const doc = product(...subtype('obj_account'), ...keep('obj_account', 'subtype.split'), ...edit.setField('attribute', 'att_account_number', 'keyRole', undefined));
      const diagnostics = physicalize(doc).diagnostics;
      expect(diagnostics.some((d) => d.code === 'PHYS_PARAM_INVALID' && d.path === '/objects/0')).toBe(true);
      // The panel directly: on the canvas, the node's error badge changes the header text selectObject matches.
      render(<PropertiesPanel doc={doc} selection={{ kind: 'object', id: 'obj_account' }} select={() => {}} emit={() => {}} diagnostics={diagnostics} />);
      const shown = [...document.querySelectorAll('.stc-field-error')];
      expect(shown.map((e) => e.textContent)).toEqual([
        'Error: Account keeps history, so each of its kinds links to it by its key, and it has none. Set Key to Primary on an attribute, or set Keep history to No.',
      ]);
      expect(shown[0]!.closest('.stc-field-invalid')!.textContent).toContain('Key:');
    });
  });

  it('excludes candidates that would close a cycle, however far down the chain', () => {
    setup(product(...subtype('obj_account'), { op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_loan' } }));
    selectObject('Account');
    expect(options('Is a kind of')).toEqual(['Nothing (standalone)']); // Loan and Branch both descend from Account
  });

  it('a rejected set shows SUPERTYPE_INVALID in plain words', () => {
    const doc = product(...subtype('obj_account'));
    const r = applyText('model', JSON.stringify(doc), [{ op: 'updateObject', id: 'obj_account', set: { supertype: 'obj_loan' } }]);
    if (r.ok) throw new Error('core accepted a supertype cycle');
    const state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], physicalStale: false };
    render(<Canvas state={state} layer="logical" onLayerChange={() => {}} host={{ post: () => {} }} rejected={r.errors} />);
    const text = screen.getByRole('alert').textContent!;
    expect(text).toContain('SUPERTYPE_INVALID');
    expect(text).toContain('Account: "Is a kind of" must name an existing object, and kinds cannot loop back to themselves.');
    expect(text).not.toContain(r.errors.find((e) => e.code === 'SUPERTYPE_INVALID')!.message);
  });

  it('offers "Store kinds as" only on an object with kinds; a kind shows "Stored with…" and no pattern picker', () => {
    setup(product());
    selectObject('Account');
    expect(patterns()).toEqual(['(none)', '1:1']);
    cleanup();
    setup(product(...subtype('obj_account')));
    selectObject('Account');
    expect(patterns()).toEqual(['Default: a table per kind', '1:1', 'Store kinds as: one table for all kinds', 'Store kinds as: a table per kind']);
    expect(screen.getAllByText(/a table per kind \(subtype\.split, the default\), one table for all kinds \(subtype\.rollup\)/).length).toBeGreaterThan(0); // help keeps the technical names
    cleanup();
    setup(product(...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: '1:1' })));
    selectObject('Loan'); // Account is 1:1, so Loan keeps its own table
    expect(patterns()).toEqual(['(none)', '1:1']);
    cleanup();
    setup(product(...subtype('obj_account')));
    selectObject('Loan');
    const phys = screen.getByRole('region', { name: 'Physicalization' });
    expect([...phys.querySelectorAll('label')].some((l) => l.textContent === 'Pattern')).toBe(false);
    expect(phys.textContent).toContain('Stored with Account (a table per kind).');
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(screen.getByRole('complementary', { name: 'Properties of object Account' })).toBeTruthy();
  });

  it('a "Store kinds as" setting without kinds shows the warning and a reset that clears it (#234)', () => {
    const doc = product(...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup', history: 'scd2', params: { discriminatorColumn: 'account_kind' } }));
    const { diagnostics } = physicalize(doc);
    const posted: ModelOpBatch[] = [];
    render(<PropertiesPanel doc={doc} selection={{ kind: 'object', id: 'obj_account' }} select={() => {}} emit={(ops) => void posted.push(ops)} diagnostics={diagnostics} />);
    const note = 'Account has no kinds, so its "Store kinds as" setting is ignored and it is stored in its own table. Reset it, or make another object a kind of Account.';
    expect(plainText(doc, diagnostics.find((d) => d.objectId === 'obj_account')!)).toBe(note);
    expect(screen.getByRole('note').textContent).toContain(note);
    expect(screen.getByRole('note').closest('details')!.open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to its own table' }));
    expect(posted).toEqual([edit.setPhysicalization('obj_account', { pattern: '1:1', history: 'scd2' })]);
    expect(physicalize(apply(doc, posted[0]!)).diagnostics.filter((d) => d.objectId === 'obj_account')).toEqual([]);
  });

  it('rollup shows the discriminatorColumn param, set and cleared within params', () => {
    const doc = product(...subtype('obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup', params: { partitionBy: ['att_account_number'] } }));
    const { batch } = setup(doc);
    selectObject('Loan');
    expect(screen.getByRole('region', { name: 'Physicalization' }).textContent).toContain('Stored with Account (one table for all kinds). Only its column names can be changed here.');
    selectObject('Account');
    type('Kind column name', 'account_kind');
    expect(batch()).toEqual(
      edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup', params: { partitionBy: ['att_account_number'], discriminatorColumn: 'account_kind' } }),
    );
    cleanup();
    const withCol = setup(apply(doc, edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup', params: { discriminatorColumn: 'account_kind' } })));
    selectObject('Account');
    type('Kind column name', '');
    expect(withCol.batch()).toEqual(edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' }));
  });

  // D70 (#181): kinds of kinds. Account -> Loan -> Branch: Account is the root and decides for every level.
  describe('multi-level kinds (D70)', () => {
    const grand: ModelOpBatch = [{ op: 'updateObject', id: 'obj_branch', set: { supertype: 'obj_loan' } }];
    const tree = (...ops: ModelOpBatch) => product(...subtype('obj_account'), ...grand, ...ops);
    const physText = () => screen.getByRole('region', { name: 'Physicalization' }).textContent!;
    const historyControl = () => screen.queryByLabelText('Keep history');

    it('rollup: every level is "Stored with" the root; a middle kind with kinds gets no "Store kinds as"; no History below the root', () => {
      setup(tree(...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' })));
      selectObject('Branch');
      expect(physText()).toContain('Stored with Account (one table for all kinds). Only its column names can be changed here.');
      expect(historyControl()).toBeNull();
      selectObject('Loan');
      expect(physText()).toContain('Stored with Account (one table for all kinds).');
      expect([...screen.getByRole('region', { name: 'Physicalization' }).querySelectorAll('label')].some((l) => l.textContent === 'Pattern')).toBe(false);
      expect(historyControl()).toBeNull();
      selectObject('Account');
      expect(patterns()).toContain('Store kinds as: one table for all kinds');
      expect(historyControl()).not.toBeNull();
    });

    it('split: every level shows History, and a lower kind says which parent its table links to', () => {
      setup(tree(...split));
      selectObject('Branch');
      expect(physText()).toContain("Stored with Account (a table per kind). Its table links to Loan's.");
      expect(historyControl()).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Account' }));
      expect(screen.getByRole('complementary', { name: 'Properties of object Account' })).toBeTruthy();
      selectObject('Loan');
      expect(physText()).toContain('Stored with Account (a table per kind).');
      expect(physText()).not.toContain('links to');
      expect(historyControl()).not.toBeNull();
    });

    it('"Is a kind of" a middle kind leaves the root\'s pattern alone, set or not', () => {
      const { batch } = setup(product(...subtype('obj_account')));
      selectObject('Branch');
      fireEvent.change(field('Is a kind of'), { target: { value: 'obj_loan' } });
      expect(batch()).toEqual(grand);
      cleanup();
      const stored = setup(product(...subtype('obj_account'), ...split));
      selectObject('Branch');
      fireEvent.change(field('Is a kind of'), { target: { value: 'obj_loan' } });
      expect(stored.batch()).toEqual(grand);
    });

    it('an object that stores its own kinds hands its pattern to the new root when it becomes a kind', () => {
      // Branch -> Loan (rollup); then Loan becomes a kind of Account, which has no pattern.
      const doc = product(...grand, ...edit.setPhysicalization('obj_loan', { pattern: 'subtype.rollup', history: 'scd2' }));
      const { batch } = setup(doc);
      selectObject('Loan');
      fireEvent.change(field('Is a kind of'), { target: { value: 'obj_account' } });
      const ops = batch();
      expect(ops).toEqual([...subtype('obj_account'), ...edit.setPhysicalization('obj_loan', { pattern: '1:1', history: 'scd2' }), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' })]);
      // No pattern errors left (rolling these example objects together may clash column names, which is unrelated).
      expect(physicalize(apply(doc, ops)).diagnostics.filter((d) => d.code === 'PHYS_PARAM_INVALID')).toEqual([]);
    });

    it("a middle kind's own pattern: the warning names the root, and the reset clears it", () => {
      const doc = structuredClone(tree(...split));
      doc.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: 'subtype.rollup' }; // hand-edited
      const diagnostics = physicalize(doc).diagnostics;
      const posted: CanvasToHost[] = [];
      render(<Canvas state={{ type: 'state', version: 7, doc, diagnostics, physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
      fireEvent.doubleClick([...document.querySelectorAll('.stc-node-header')].find((e) => e.textContent!.startsWith('Loan'))!);
      expect(physText()).toContain("Loan is a kind of Account, so Account's settings decide how it is stored; it cannot have its own pattern.");
      fireEvent.click(button('Reset to stored with Account'));
      expect(posted.filter((m) => m.type === 'ops').map((m) => (m.type === 'ops' ? m.ops : []))).toEqual([edit.setPhysicalization('obj_loan', null)]);
      cleanup();
      // A grandchild kind with its own pattern: the root, not its parent, decides.
      const deep = structuredClone(tree(...split));
      deep.objects.find((o) => o.id === 'obj_branch')!.physicalization = { pattern: 'subtype.split' };
      const d = physicalize(deep).diagnostics.find((x) => x.objectId === 'obj_branch' && x.code === 'PHYS_PARAM_INVALID')!;
      expect(plainText(deep, d)).toBe('Branch is a kind of Loan, so Account decides how every kind below it is stored; it cannot have its own pattern. Reset it to stored with Account.');
      // Under a root without a subtype pattern, the reset gives the kind back its own table.
      const loose = structuredClone(tree(...edit.setPhysicalization('obj_account', { pattern: '1:1' })));
      loose.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: 'subtype.rollup' };
      const l = physicalize(loose).diagnostics.find((x) => x.objectId === 'obj_loan' && x.code === 'PHYS_PARAM_INVALID')!;
      expect(plainText(loose, l)).toBe("Loan is a kind of Account, so Account's settings decide how it is stored; it cannot have its own pattern. Reset it, and choose how kinds are stored on Account.");
      render(<Canvas state={{ type: 'state', version: 7, doc: loose, diagnostics: physicalize(loose).diagnostics, physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: () => {} }} />);
      fireEvent.doubleClick([...document.querySelectorAll('.stc-node-header')].find((e) => e.textContent!.startsWith('Loan'))!);
      expect(button('Reset to its own table')).toBeTruthy();
    });

    it('a rolled-up grandchild\'s ignored params name the root', () => {
      const doc = structuredClone(tree(...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' })));
      doc.objects.find((o) => o.id === 'obj_branch')!.physicalization = { pattern: '1:1', history: 'scd2' };
      const d = physicalize(doc).diagnostics.find((x) => x.objectId === 'obj_branch' && x.code === 'PHYS_PARAM_IGNORED')!;
      expect(plainText(doc, d)).toBe("Branch is stored in Account's table (one table for all kinds), so Account's Keep history setting decides for it. Set Keep history to No on Branch.");
      expect(where(doc, d.path)).toBe('Branch › Keep history'); // the field sits outside Physicalization (#256)
    });

    it('"Is a kind of" never offers a loop; a three-level tree draws one generalisation edge per hop', () => {
      setup(tree());
      selectObject('Account');
      expect(options('Is a kind of')).toEqual(['Nothing (standalone)']);
      const edges = buildGraph(tree(), 'logical').edges.filter((e) => e.type === 'generalisation').map((e) => [e.source, e.target]);
      expect(edges).toEqual(expect.arrayContaining([['obj_account', 'obj_loan'], ['obj_loan', 'obj_branch']]));
      expect(edges).toHaveLength(2);
    });
  });

  it("labels a kind's table link in words, not with the kind's id (#207)", () => {
    const doc = product(...subtype('obj_account'), { op: 'setPhysicalization', target: 'obj_account', physicalization: { pattern: 'subtype.split' } });
    const fk = buildGraph({ ...doc, physical: physicalize(doc).physical }, 'physical').edges.find((e) => e.target === 'tbl_loan' && e.data.label === 'kind of');
    expect(fk?.data).toMatchObject({ title: expect.stringMatching(/^loan holds the foreign key: loan\.\w+ → account\.\w+$/) });
  });

  it('draws a generalisation edge supertype -> subtype that cannot be selected as a relationship', () => {
    const doc = product(...subtype('obj_account'));
    const gen = buildGraph(doc, 'logical').edges.find((e) => e.type === 'generalisation');
    expect(gen).toEqual({ id: 'obj_loan#supertype', source: 'obj_account', target: 'obj_loan', type: 'generalisation', data: { label: 'Loan is a kind of Account' } });
    expect(buildGraph(doc, 'physical').edges.some((e) => e.type === 'generalisation')).toBe(false);
    // Not selectable or focusable, so it never becomes a relationship selection (the click handlers also require a rel_ id).
    expect(edgeInteraction(gen!)).toMatchObject({ selectable: false, focusable: false, deletable: false, ariaLabel: 'Loan is a kind of Account' });
    expect(edgeInteraction(buildGraph(doc, 'logical').edges.find((e) => e.type === 'crowsfoot')!)).toMatchObject({ selectable: true });
    setup(doc);
    // The hollow triangle marker sits at the supertype (source) end; jsdom does not lay out React Flow edges, so render the edge itself.
    expect(document.querySelector('marker#stc-generalisation path.stc-marker-hollow')).not.toBeNull();
    const { container } = render(
      <ReactFlowProvider>
        <svg>
          <GeneralisationEdge {...({ id: gen!.id, source: gen!.source, target: gen!.target, sourceX: 0, sourceY: 0, targetX: 200, targetY: 0, data: gen!.data } as unknown as EdgeProps<Edge<{ label: string }>>)} />
        </svg>
      </ReactFlowProvider>,
    );
    expect(container.querySelector('path.stc-edge')!.getAttribute('marker-start')).toBe('url(#stc-generalisation)');
    expect(container.querySelector('title')!.textContent).toBe('Loan is a kind of Account'); // tooltip
  });
});
