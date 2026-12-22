// #212: renaming something whose table or column name is pinned asks whether that name follows; one batch either way.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyModelText, load, modelKind, serialize } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost } from '../src/protocol.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const legacy = (): ModelDoc => {
  const doc = structuredClone(exampleModel('product'));
  doc.objects.find((o) => o.id === 'obj_loan')!.physicalization = {
    pattern: '1:1',
    params: { tableName: 'LN_MST', columns: [{ attr: 'att_principal', physicalName: 'PRN_AMT', physicalType: 'DECIMAL(20,2)' }] },
  };
  return doc;
};

function setup(doc: ModelDoc) {
  const posted: CanvasToHost[] = [];
  const view = render(
    <Canvas
      state={{ type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false }}
      layer="logical"
      onLayerChange={() => {}}
      host={{ post: (m) => void posted.push(m) }}
    />,
  );
  const node = (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const f2 = (id: string, from: string, to: string) => {
    fireEvent.keyDown(node(id), { key: 'F2' });
    const input = screen.getByLabelText(`Rename ${from}`) as HTMLInputElement;
    fireEvent.change(input, { target: { value: to } });
    fireEvent.submit(input.form!);
  };
  const openPanel = (id: string) => fireEvent.click(node(id).querySelector('.stc-node-header')!);
  const panelName = () => screen.getByLabelText('Name') as HTMLInputElement;
  return { posted, node, f2, openPanel, panelName };
}
const prompt = () => screen.queryByRole('alertdialog');
const answer = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const rename = (id: string, name: string) => ({ op: id.startsWith('obj_') ? 'updateObject' : 'updateAttribute', id, set: { name } });

describe('renaming a pinned name', () => {
  it('F2 on an object asks, says what it does to a deployed table, and posts rename and unpin as one batch', () => {
    const doc = legacy();
    const { posted, f2 } = setup(doc);
    f2('obj_loan', 'Loan', 'Credit agreement');
    expect(posted).toEqual([]);
    expect(prompt()!.textContent).toContain('Its table name is pinned as LN_MST. Rename the table to credit_agreement too?');
    expect(prompt()!.textContent).toContain('a create script makes a new, empty table; only an alter script renames it');
    expect(document.activeElement?.textContent).toBe('Keep LN_MST');
    answer('Rename the table too');
    expect(prompt()).toBeNull();
    expect(posted).toEqual([
      {
        type: 'ops',
        baseVersion: 7,
        physicalize: 'required',
        ops: [
          rename('obj_loan', 'Credit agreement'),
          { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', params: { columns: [{ attr: 'att_principal', physicalName: 'PRN_AMT', physicalType: 'DECIMAL(20,2)' }] } } },
        ],
      },
    ]);
    const r = applyModelText(serialize(doc, modelKind), (posted[0] as { ops: unknown }).ops, {}, 'required');
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const after = load(r.text, modelKind) as { doc: ModelDoc };
    expect(after.doc.physical.find((t) => t.id === 'tbl_loan')?.name).toBe('credit_agreement');
  });

  it('the panel Name field asks for an attribute; Keep posts the rename alone', () => {
    const { posted, node, panelName } = setup(legacy());
    fireEvent.click(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(prompt()!.textContent).toContain('Its column name is pinned as PRN_AMT. Rename the column to amount_lent too?');
    answer('Keep PRN_AMT');
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('att_principal', 'Amount lent')] }]);
  });

  it('Escape posts nothing and puts the old name back in the panel', () => {
    const { posted, openPanel, panelName } = setup(legacy());
    openPanel('obj_loan');
    panelName().focus();
    fireEvent.change(panelName(), { target: { value: 'Credit' } });
    // Not prevented, a browser would press the newly focused Keep button with this same Enter.
    expect(fireEvent.keyDown(panelName(), { key: 'Enter' })).toBe(false);
    expect(document.activeElement?.textContent).toBe('Keep LN_MST');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(prompt()).toBeNull();
    expect(posted).toEqual([]);
    expect(panelName().value).toBe('Loan');
  });

  it('another pinned rename while one is waiting keeps the first, with its pin', () => {
    const { posted, f2, openPanel, node, panelName } = setup(legacy());
    f2('obj_loan', 'Loan', 'Credit');
    openPanel('obj_loan');
    fireEvent.click(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('obj_loan', 'Credit')] }]);
    expect(prompt()!.textContent).toContain('PRN_AMT');
  });

  it('does not ask when nothing is pinned, when only a type is, or when the pinned name is the generated one', () => {
    const doc = legacy();
    const loan = doc.objects.find((o) => o.id === 'obj_loan')!;
    loan.physicalization = { pattern: '1:1', params: { tableName: 'credit', columns: [{ attr: 'att_principal', physicalType: 'DECIMAL(20,2)' }] } };
    const { posted, f2, node, panelName } = setup(doc);
    f2('obj_account', 'Account', 'Ledger account');
    f2('obj_loan', 'Loan', 'Credit');
    fireEvent.click(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(prompt()).toBeNull();
    expect(posted).toHaveLength(3);
  });
});
