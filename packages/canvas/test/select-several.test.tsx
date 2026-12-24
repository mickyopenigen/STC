// #309: Shift selects several objects; the panel then sets "Is a kind of" and "Keep history" for all of them in one batch.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { applyText } from '@stc/core';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import * as edit from '../src/edit/ops.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { exampleModel } from './examples.js';

afterEach(cleanup);

function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}
/** Account, Loan and two objects of its own: Branch and Card. */
const product = (...ops: ModelOpBatch) =>
  apply(exampleModel('product'), [{ op: 'addObject', name: 'Branch', layers: ['logical'] }, { op: 'addObject', name: 'Card', layers: ['logical'] }, ...ops] as ModelOpBatch);
const kind = (id: string, supertype: string): ModelOpBatch => [{ op: 'updateObject', id, set: { supertype } }];
const history = (id: string): ModelOpBatch => [{ op: 'setPhysicalization', target: id, physicalization: { pattern: '1:1', history: 'scd2' } }];

function setup(doc: ModelDoc = product(), layer: ViewLayer = 'logical') {
  const posted: CanvasToHost[] = [];
  const ui = (d: ModelDoc, l: ViewLayer, rejected?: Parameters<typeof Canvas>[0]['rejected']) => (
    <Canvas state={{ type: 'state', version: 7, doc: d, diagnostics: [], physicalStale: false } satisfies StateMessage} layer={l} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} {...(rejected ? { rejected } : {})} />
  );
  const view = render(ui(doc, layer));
  /** The one batch posted since the last call, which core must accept; with the model it gives. */
  const batch = () => {
    const ops = posted.splice(0).flatMap((m) => (m.type === 'ops' ? [m.ops as ModelOpBatch] : []));
    expect(ops).toHaveLength(1);
    return { ops: ops[0]!, doc: apply(doc, ops[0]!) };
  };
  return { posted, batch, next: (d: ModelDoc, l = layer, rejected?: Parameters<typeof Canvas>[0]['rejected']) => view.rerender(ui(d, l, rejected)) };
}

const node = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
const header = (id: string) => node(id).querySelector<HTMLElement>('.stc-node-header')!;
const picked = () => [...document.querySelectorAll<HTMLElement>('.react-flow__node.selected')].map((n) => n.dataset.id).sort();
const shift = (...ids: string[]) => ids.forEach((id) => fireEvent.click(header(id), { shiftKey: true }));
const together = () => fireEvent.click(screen.getByRole('button', { name: 'Change together' }));
const field = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const set = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const options = (label: string) => [...field(label).options].map((o) => o.text);
const listed = (label: string) => within(screen.getByRole('list', { name: label })).getAllByRole('listitem').map((e) => e.textContent);
const dialog = () => screen.queryByRole('dialog', { name: 'Properties' });

describe('selecting several objects', () => {
  it('Shift+click adds a box and takes it out again; a plain click goes back to one', () => {
    const { posted } = setup();
    fireEvent.click(header('obj_loan'));
    shift('obj_branch', 'obj_card');
    expect(picked()).toEqual(['obj_branch', 'obj_card', 'obj_loan']);
    expect(document.querySelectorAll('.stc-dim')).toHaveLength(0);
    shift('obj_loan');
    expect(picked()).toEqual(['obj_branch', 'obj_card']);
    expect(dialog()).toBeNull(); // selecting does not open the panel (#308)
    fireEvent.click(header('obj_account'));
    expect(picked()).toEqual(['obj_account']);
    expect(posted).toEqual([]);
  });

  it('says how many off the diagram, where it would cover a box (#301)', () => {
    setup();
    shift('obj_branch', 'obj_card');
    expect(screen.getByText(/^2 selected/).closest('.stc-flow')).toBeNull();
    expect(screen.getByRole('button', { name: 'Change together' }).closest('.stc-flow')).toBeNull();
  });

  it('works on an attribute row and on the ⋯ button, and a Shift+double-click opens nothing', () => {
    setup();
    fireEvent.click(node('obj_loan').querySelector('[data-attr]')!, { shiftKey: true });
    fireEvent.click(node('obj_account').querySelector('.stc-node-props')!, { shiftKey: true });
    expect(picked()).toEqual(['obj_account', 'obj_loan']);
    fireEvent.doubleClick(header('obj_loan'), { shiftKey: true });
    expect(dialog()).toBeNull();
  });

  it('keyboard only: Shift+Enter selects, Enter opens the panel with the focus in it, Escape closes it and then clears', () => {
    setup();
    for (const id of ['obj_loan', 'obj_branch']) {
      node(id).focus();
      fireEvent.keyDown(node(id), { key: 'Enter', shiftKey: true });
    }
    expect(picked()).toEqual(['obj_branch', 'obj_loan']);
    fireEvent.keyDown(node('obj_branch'), { key: 'Enter' });
    expect(listed('Selected objects')).toEqual(['Loan', 'Branch']);
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(field('Is a kind of'), { key: 'Escape' });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(node('obj_branch'));
    expect(picked()).toHaveLength(2);
    fireEvent.keyDown(node('obj_branch'), { key: 'Escape' });
    expect(picked()).toEqual([]);
  });

  it('Delete, F2 and A change nothing and say why', () => {
    const { posted } = setup();
    shift('obj_loan', 'obj_branch');
    for (const key of ['Delete', 'Backspace', 'F2', 'a']) fireEvent.keyDown(node('obj_loan'), { key });
    expect(posted).toEqual([]);
    expect(dialog()).toBeNull();
    expect(document.querySelector('.stc-add-row')).toBeNull();
    expect(screen.getByText(/works on one object at a time/)).toBeTruthy();
  });

  it('drops an object that goes away, and the open panel follows', () => {
    const { next } = setup();
    shift('obj_loan', 'obj_branch', 'obj_card');
    together();
    next(apply(product(), [{ op: 'removeObject', id: 'obj_card' }]));
    expect(listed('Selected objects')).toEqual(['Loan', 'Branch']);
    shift('obj_loan');
    expect(screen.getByRole('complementary', { name: 'Properties of object Branch' })).toBeTruthy();
  });

  it('tables on the physical layer can be selected but have nothing to change (D23)', () => {
    const { posted } = setup(exampleModel('product'), 'physical');
    for (const id of ['tbl_loan', 'tbl_account']) fireEvent.click(node(id), { shiftKey: true });
    expect(picked()).toEqual(['tbl_account', 'tbl_loan']);
    expect(screen.queryByRole('button', { name: 'Change together' })).toBeNull();
    for (const key of ['Enter', 'Delete', 'F2', 'a']) fireEvent.keyDown(node('tbl_loan'), { key });
    expect(dialog()).toBeNull();
    expect(posted).toEqual([]);
  });
});

describe('changing several objects', () => {
  it('"Is a kind of" makes all of them kinds in one batch', () => {
    const { batch } = setup();
    shift('obj_loan', 'obj_branch');
    together();
    expect(options('Is a kind of')).toEqual(['Nothing (standalone)', 'Account', 'Card']); // none of the selected
    set('Is a kind of', 'obj_account');
    const { ops } = batch();
    expect([...ops].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([...kind('obj_branch', 'obj_account'), ...kind('obj_loan', 'obj_account')]);
  });

  it('gives a parent with settings of its own one pattern change, not one per object', () => {
    const { batch } = setup(product(...history('obj_account')));
    shift('obj_loan', 'obj_branch');
    together();
    set('Is a kind of', 'obj_account');
    const { ops, doc } = batch();
    expect(ops.filter((o) => o.op === 'setPhysicalization' && o.target === 'obj_account')).toHaveLength(1);
    expect(doc.objects.find((o) => o.id === 'obj_account')!.physicalization).toEqual({ pattern: 'subtype.split', history: 'scd2' });
  });

  it('taking away the last kinds together also resets how their parent stores kinds', () => {
    const { batch } = setup(product(...kind('obj_loan', 'obj_account'), ...kind('obj_branch', 'obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' })));
    shift('obj_loan', 'obj_branch');
    together();
    set('Is a kind of', '');
    const { doc } = batch();
    expect(doc.objects.filter((o) => o.supertype || o.physicalization?.pattern.startsWith('subtype.'))).toEqual([]);
  });

  it('"Keep history" turns on for all of them in one batch, keeping other settings', () => {
    const { batch } = setup(product(...edit.setPhysicalization('obj_loan', { pattern: '1:1', params: { partitionBy: [] } }), ...history('obj_card')));
    shift('obj_loan', 'obj_branch', 'obj_card');
    together();
    set('Keep history', 'scd2');
    const { ops, doc } = batch();
    expect(ops.some((o) => o.op === 'setPhysicalization' && o.target === 'obj_card')).toBe(false); // already on
    for (const id of ['obj_loan', 'obj_branch', 'obj_card']) expect(doc.objects.find((o) => o.id === id)!.physicalization?.history).toBe('scd2');
    expect(doc.objects.find((o) => o.id === 'obj_loan')!.physicalization!.params).toEqual({ partitionBy: [] });
  });

  it('shows different values as different, and can still set all of them to No and Nothing', () => {
    const { batch } = setup(product(...history('obj_loan'), ...kind('obj_card', 'obj_account')));
    shift('obj_loan', 'obj_card');
    together();
    expect(field('Keep history').selectedOptions[0]!.text).toBe('Different values');
    expect(listed('Keep history now')).toEqual(['Keep every version (SCD2): Loan', 'No: Card']);
    expect(listed('Is a kind of now')).toEqual(['Nothing (standalone): Loan', 'Account: Card']);
    set('Keep history', '');
    expect(batch().doc.objects.some((o) => o.physicalization?.history)).toBe(false);
    set('Is a kind of', '');
    expect(batch().doc.objects.some((o) => o.supertype)).toBe(false);
  });

  it("leaves a kind stored in its parent's table out of Keep history, and says so", () => {
    const { batch } = setup(product(...kind('obj_card', 'obj_account'), ...edit.setPhysicalization('obj_account', { pattern: 'subtype.rollup' })));
    shift('obj_card', 'obj_branch');
    together();
    expect(screen.getByText("Card is stored in Account's table, so Account's Keep history setting decides for it.")).toBeTruthy();
    set('Keep history', 'scd2');
    expect(batch().ops).toEqual(history('obj_branch'));
  });

  it('leaves Keep history out on the conceptual layer, as for one object', () => {
    setup(apply(product(), ['obj_loan', 'obj_branch'].map((id) => ({ op: 'setLayers', id, layers: ['conceptual', 'logical'] })) as ModelOpBatch), 'conceptual');
    shift('obj_loan', 'obj_branch');
    together();
    expect(field('Is a kind of')).toBeTruthy();
    expect(screen.queryByLabelText('Keep history')).toBeNull();
  });

  it('refused for one object: core changes nothing and the message names that object', () => {
    const doc = product(...kind('obj_loan', 'obj_account'));
    const { next } = setup(doc);
    shift('obj_account', 'obj_branch');
    together();
    expect(options('Is a kind of')).not.toContain('Loan'); // not offered: Loan is a kind of Account
    const r = applyText('model', JSON.stringify(doc), edit.setSupertype(doc, ['obj_account', 'obj_branch'], 'obj_loan').ops);
    if (r.ok) throw new Error('core accepted a loop');
    next(doc, 'logical', r.errors);
    const text = screen.getByRole('alert').textContent!;
    expect(text).toContain('Account: "Is a kind of" must name an existing object');
    expect(text).not.toContain('Branch');
    expect(picked()).toEqual(['obj_account', 'obj_branch']);
  });
});
