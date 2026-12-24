// #212, #270: renaming something whose table or column name would change, or is pinned, asks whether that name follows; one batch either way.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyModelText, load, modelKind, serialize } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import { renameQuestion } from '../src/components/RenamePrompt.js';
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
  const openPanel = (id: string) => fireEvent.doubleClick(node(id).querySelector('.stc-node-header')!);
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
    expect(document.activeElement?.textContent).toBe('Rename the table too');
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
    fireEvent.doubleClick(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(prompt()!.textContent).toContain('Its column name is pinned as PRN_AMT. Rename the column to amount_lent too?');
    answer('Keep the name PRN_AMT');
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('att_principal', 'Amount lent')] }]);
  });

  it('Escape posts nothing and puts the old name back in the panel', () => {
    const { posted, openPanel, panelName } = setup(legacy());
    openPanel('obj_loan');
    panelName().focus();
    fireEvent.change(panelName(), { target: { value: 'Credit' } });
    // Not prevented, a browser would press the newly focused Rename button with this same Enter.
    expect(fireEvent.keyDown(panelName(), { key: 'Enter' })).toBe(false);
    expect(document.activeElement?.textContent).toBe('Rename the table too');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(prompt()).toBeNull();
    expect(posted).toEqual([]);
    expect(panelName().value).toBe('Loan');
  });

  it('another pinned rename while one is waiting keeps the first, with its pin', () => {
    const { posted, f2, openPanel, node, panelName } = setup(legacy());
    f2('obj_loan', 'Loan', 'Credit');
    openPanel('obj_loan');
    fireEvent.doubleClick(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('obj_loan', 'Credit')] }]);
    expect(prompt()!.textContent).toContain('PRN_AMT');
  });

  it('does not ask when the table or column keeps its name', () => {
    const doc = structuredClone(exampleModel('product'));
    doc.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: '1:1', params: { tableName: 'credit' } };
    const { posted, f2 } = setup(doc);
    f2('obj_loan', 'Loan', 'Credit');
    f2('obj_account', 'Account', 'ACCOUNT');
    expect(prompt()).toBeNull();
    expect(posted).toHaveLength(2);
  });
});

/** Physical names after a posted batch, as the host applies it. */
const physicalAfter = (doc: ModelDoc, posted: CanvasToHost) => {
  const r = applyModelText(serialize(doc, modelKind), (posted as { ops: unknown }).ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return names((load(r.text, modelKind) as { doc: ModelDoc }).doc);
};
const names = (d: ModelDoc) => d.physical.map((t) => [t.id, t.name, t.columns.map((c) => c.name)]);

describe('renaming a name that is not pinned', () => {
  const product = () => structuredClone(exampleModel('product'));

  it('says old and new name, focuses Rename (#313), which posts the rename alone', () => {
    const { posted, f2 } = setup(product());
    f2('obj_account', 'Account', 'Ledger account');
    expect(posted).toEqual([]);
    expect(prompt()!.textContent).toContain('Renaming Account to Ledger account. The table is renamed too: account → ledger_account.');
    expect(document.activeElement?.textContent).toBe('Rename the table too');
    answer('Rename the table too');
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('obj_account', 'Ledger account')] }]);
  });

  it('lists foreign key columns in other tables, and Keep leaves every name as it was in one batch', () => {
    const doc = product();
    const key = doc.objects.find((o) => o.id === 'obj_account')!.attributes.find((a) => a.keyRole === 'primary')!;
    const { posted, node, panelName } = setup(doc);
    fireEvent.doubleClick(node('obj_account').querySelector(`[data-attr="${key.id}"]`)!);
    fireEvent.change(panelName(), { target: { value: 'Ledger number' } });
    fireEvent.blur(panelName());
    const old = names(doc).find((t) => t[0] === 'tbl_loan')![2]!;
    const list = [...prompt()!.querySelectorAll('li')].map((li) => li.textContent);
    expect(list).toContainEqual(expect.stringMatching(/^column \w+ → ledger_number in loan$/));
    expect(old).toContain(list[0]!.split(' ')[1]);
    answer(screen.getByRole('button', { name: /^Keep the name/ }).textContent!);
    expect(posted).toHaveLength(1);
    expect(physicalAfter(doc, posted[0]!)).toEqual(names(doc));
  });

  it('a button under the diagram renames the selected object, without a shortcut to know (#313)', () => {
    const { posted, node } = setup(product());
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull();
    fireEvent.click(node('obj_account'));
    fireEvent.click(screen.getByRole('button', { name: 'Rename Account' }));
    const input = screen.getByLabelText('Rename Account');
    fireEvent.change(input, { target: { value: 'Ledger account' } });
    fireEvent.submit((input as HTMLInputElement).form!);
    fireEvent.click(document.activeElement!); // what Enter presses
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [rename('obj_account', 'Ledger account')] }]);
  });

  it('another rename while one is waiting keeps the names of the first', () => {
    const doc = product();
    const { posted, f2 } = setup(doc);
    f2('obj_account', 'Account', 'Ledger account');
    f2('obj_loan', 'Loan', 'Credit');
    expect(posted).toHaveLength(1);
    expect(physicalAfter(doc, posted[0]!)).toEqual(names(doc));
    expect(prompt()!.textContent).toContain('loan → credit');
  });

  it('asks for a relationship that names a link table too', () => {
    const doc = exampleModel('customer');
    const link = doc.relationships.find((r) => r.cardinality === 'M:N')!;
    const q = renameQuestion(doc, [{ op: 'updateRelationship', id: link.id, set: { name: 'Lives at' } }]);
    expect(q).toMatchObject({ what: 'table', physical: 'customer_address', generated: 'lives_at', also: [] });
    expect(physicalAfter(doc, { ops: q!.keep } as never)).toContainEqual(expect.arrayContaining(['customer_address']));
  });

  it('does not ask while a thing gets its first real name, or before it has a table', () => {
    const doc = product();
    const loan = doc.objects.find((o) => o.id === 'obj_loan')!;
    loan.name = 'New object 2';
    loan.attributes.find((a) => a.id === 'att_principal')!.name = 'New attribute';
    doc.physical = doc.physical.filter((t) => t.id !== 'tbl_account');
    const { posted, f2, node, panelName } = setup(doc);
    f2('obj_loan', 'New object 2', 'Credit');
    f2('obj_account', 'Account', 'Ledger account');
    fireEvent.doubleClick(node('obj_loan').querySelector('[data-attr="att_principal"]')!);
    fireEvent.change(panelName(), { target: { value: 'Amount lent' } });
    fireEvent.blur(panelName());
    expect(prompt()).toBeNull();
    expect(posted).toHaveLength(3);
  });
});
