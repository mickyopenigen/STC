// Drag-to-connect (#81): each gesture resolves to logical ends and posts one batch that core accepts and
// physicalizes to an FK column. Physical-layer gestures compile to the same logical ops (D23).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider, useConnection, useOptionsStore, type ConnectionInProgress } from '@xyflow/react';
import { applyText, physicalize } from '@stc/core';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { Canvas, CancelConnectOnEscape } from '../src/components/Canvas.js';
import { connect } from '../src/edit/ops.js';
import type { CanvasToHost } from '../src/protocol.js';
import { buildGraph, connectEnd } from '../src/view/graph.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

/** Applies one batch with core (one batch = one undo step on the host); fails the test on any error. */
function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}

// Without its Account → Loan relationship, so a new one does not repeat that FK column name.
const product: ModelDoc = { ...exampleModel('product'), relationships: [] };
const loanTable = (doc: ModelDoc) => {
  const p = physicalize(doc);
  expect(p.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return p.physical.find((t) => t.id === 'tbl_loan')!;
};

describe('logical gestures', () => {
  it('table → table: 1:N with the drop target on the one side, no pattern; physicalizes to an FK column', () => {
    const g = buildGraph(product, 'logical');
    const ops = connect(product, connectEnd(g, 'obj_loan')!, connectEnd(g, 'obj_account')!);
    expect(ops).toEqual([{ op: 'addRelationship', name: 'Loan Account', from: 'obj_account', to: 'obj_loan', cardinality: '1:N' }]);
    const t = loanTable(apply(product, ops));
    expect(t.foreignKeys).toMatchObject([{ realizes: 'rel_loan_account', references: { table: 'tbl_account' } }]);
  });

  it('attribute → key: the relationship and the fkOf declaration in one batch; the attribute becomes the FK column', () => {
    const g = buildGraph(product, 'logical');
    const ops = connect(product, connectEnd(g, 'obj_loan', 'att_product_type')!, connectEnd(g, 'obj_account', 'att_account_number')!);
    expect(ops).toEqual([
      { op: 'addRelationship', id: 'rel_loan_account', name: 'Loan Account', from: 'obj_account', to: 'obj_loan', cardinality: '1:N' },
      { op: 'updateAttribute', id: 'att_product_type', set: { fkOf: { relationship: 'rel_loan_account', attr: 'att_account_number' } } },
    ]);
    const after = apply(product, ops);
    expect(after.objects.find((o) => o.id === 'obj_loan')!.attributes.map((a) => a.id)).toContain('att_product_type');
    const fk = loanTable(after).foreignKeys!.find((f) => f.realizes === 'rel_loan_account')!;
    expect(fk.columns).toHaveLength(1);
    expect(loanTable(after).columns.find((c) => c.id === fk.columns[0])!.name).toBe('product_type');
  });

  it('a relationship id collision gets the numeric suffix core would assign', () => {
    const doc = apply(product, connect(product, { object: 'obj_loan' }, { object: 'obj_account' }));
    const [rel] = connect(doc, { object: 'obj_loan', attr: 'att_product_type' }, { object: 'obj_account' });
    expect(rel).toMatchObject({ id: 'rel_loan_account_2' });
  });
});

describe('physical gestures', () => {
  it('column → key column produces the same logical ops as the logical gesture', () => {
    const g = buildGraph(product, 'physical');
    const child = connectEnd(g, 'tbl_loan', 'col_loan__product_type')!;
    const parent = connectEnd(g, 'tbl_account', 'col_account__account_number')!;
    expect([child, parent]).toEqual([
      { object: 'obj_loan', attr: 'att_product_type' },
      { object: 'obj_account', attr: 'att_account_number' },
    ]);
    expect(connectEnd(g, 'tbl_loan')).toEqual({ object: 'obj_loan' });
    expect(JSON.stringify(connect(product, child, parent))).not.toMatch(/"(tbl|col)_/);
  });

  it('relationship and registry-link tables and ghosts are not ends', () => {
    const customer = exampleModel('customer');
    const g = buildGraph(customer, 'physical');
    expect(connectEnd(g, 'tbl_customer_address')).toBeUndefined();
    expect(connectEnd(g, 'tbl_holds')).toBeUndefined();
    expect(connectEnd(buildGraph(customer, 'logical'), 'product:obj_account')).toBeUndefined();
  });

  it('only object tables get connect handles, with a tooltip on the others', () => {
    const { container } = render(
      <Canvas state={{ type: 'state', version: 1, doc: exampleModel('customer'), diagnostics: [], registry: exampleRegistry, physicalStale: false }} layer="physical" onLayerChange={() => {}} host={{ post: () => {} }} />,
    );
    const connectable = (id: string) => container.querySelectorAll(`.react-flow__node[data-id="${id}"] .react-flow__handle.connectable`).length;
    expect(connectable('tbl_customer')).toBeGreaterThan(0);
    expect(connectable('tbl_customer_address')).toBe(0);
    expect(container.querySelector('.react-flow__node[data-id="tbl_holds"] [role="group"]')!.getAttribute('title')).toMatch(/Not a drop target/);
  });
});

describe('keyboard and Escape', () => {
  it('"Add relationship" in the properties panel posts the table → table batch', () => {
    const posted: CanvasToHost[] = [];
    const { container } = render(
      <Canvas state={{ type: 'state', version: 3, doc: product, diagnostics: [], physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />,
    );
    fireEvent.doubleClick(container.querySelector('.react-flow__node[data-id="obj_loan"]')!);
    fireEvent.change(screen.getByLabelText('Object Loan references'), { target: { value: 'obj_account' } });
    fireEvent.click(screen.getByText('Add relationship'));
    expect(posted).toEqual([{ type: 'ops', baseVersion: 3, ops: connect(product, { object: 'obj_loan' }, { object: 'obj_account' }) }]);
  });

  it('Escape during a connect drag cancels it', () => {
    const onCancel = vi.fn();
    let start = () => {};
    function Probe() {
      const update = useOptionsStore((s) => s.updateConnection);
      const p = { x: 0, y: 0 };
      start = () => update({ inProgress: true, isValid: null, from: p, to: p, pointer: p, fromHandle: null, toHandle: null, fromNode: null, toNode: null, fromPosition: 'right', toPosition: 'left' } as unknown as ConnectionInProgress);
      return <output>{String(useConnection((c) => c.inProgress))}</output>;
    }
    render(
      <ReactFlowProvider>
        <CancelConnectOnEscape onCancel={onCancel} />
        <Probe />
      </ReactFlowProvider>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
    act(() => start());
    expect(screen.getByText('true')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(screen.getByText('false')).toBeTruthy();
  });
});
