// #312: a code list is created from its field, and its values are typed one after another.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText, modelKind, serialize } from '@stc/core';
import type { Diagnostic } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

/** The canvas over a host that answers only when told to, with the properties of Customer > Full name open. */
function setup(doc: ModelDoc = exampleModel('customer')) {
  const posted: CanvasToHost[] = [];
  const host = { post: (m: CanvasToHost) => void posted.push(m) };
  let state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false };
  let answered = 0;
  const ui = (rejected?: Diagnostic[]) => <Canvas state={state} layer="logical" onLayerChange={() => {}} host={host} {...(rejected ? { rejected } : {})} />;
  const view = render(ui());
  fireEvent.doubleClick(view.container.querySelector('[data-attr="att_full_name"]')!);
  const batches = () => posted.flatMap((m) => (m.type === 'ops' ? [m] : []));
  return {
    batches,
    /** Applies the next unanswered batch as the host does: refused when it was not made for the current version. */
    answer: async () => {
      const batch = batches()[answered++]!;
      expect(batch.baseVersion).toBe(state.version);
      const r = applyText('model', serialize(state.doc!, modelKind), batch.ops);
      if (r.ok) state = { ...state, version: state.version + 1, doc: JSON.parse(r.text) as ModelDoc };
      await act(async () => view.rerender(ui(r.ok ? undefined : r.errors)));
      return state.doc!;
    },
  };
}

const press = () => fireEvent.click(screen.getByRole('button', { name: 'New code list…' }));
const box = (what: string) => screen.getByLabelText(`New ${what} for Full name`) as HTMLInputElement;
const type = (what: string, value: string) => fireEvent.change(box(what), { target: { value } });
const enter = () => fireEvent.submit(box('code').form!);

describe('New code list…', () => {
  it('adds a list named after the field and attaches it in one batch, then opens it with the cursor in the code box', async () => {
    const { batches, answer } = setup();
    press();
    press(); // a double click makes one list
    expect(batches()).toHaveLength(1);
    const doc = await answer();
    expect(batches().map((b) => b.ops)).toEqual([
      [
        { op: 'addVvl', id: 'vvl_full_name', name: 'Full name' },
        { op: 'assignVvl', attributeId: 'att_full_name', vvlRef: 'vvl_full_name' },
      ],
    ]);
    expect(doc.vvls).toEqual([{ id: 'vvl_full_name', name: 'Full name', values: [] }]);
    expect(document.activeElement).toBe(box('code'));
    expect((screen.getByLabelText('Code list') as HTMLSelectElement).value).toBe('vvl_full_name');
  });

  it('takes a free name when another list has it', async () => {
    const doc = structuredClone(exampleModel('customer'));
    doc.vvls = [{ id: 'vvl_full_name', name: 'full name', values: [] }];
    const { batches } = setup(doc);
    press();
    expect(batches()[0]!.ops[0]).toEqual({ op: 'addVvl', id: 'vvl_full_name_2', name: 'Full name 2' });
  });
});

describe('typing values', () => {
  it('Enter puts the cursor back in the code box; values typed before the host answers all arrive', async () => {
    const { batches, answer } = setup();
    press();
    await answer();
    for (const [code, label, description] of [['APPLIED', 'Applied', 'Waiting for a decision.'], ['OPEN', '', 'Paid out.'], ['CLOSED', 'Closed', '']] as const) {
      type('code', code);
      type('label', label);
      type('description', description);
      box('description').focus();
      enter();
      expect(document.activeElement).toBe(box('code'));
      expect([box('code'), box('label'), box('description')].map((b) => b.value)).toEqual(['', '', '']);
    }
    expect(batches()).toHaveLength(2);
    await answer();
    await answer();
    const doc = await answer();
    expect(doc.vvls[0]!.values).toEqual([
      { code: 'APPLIED', label: 'Applied', description: 'Waiting for a decision.' },
      { code: 'OPEN', description: 'Paid out.' },
      { code: 'CLOSED', label: 'Closed' },
    ]);
    expect((screen.getByLabelText('Description of OPEN') as HTMLTextAreaElement).value).toBe('Paid out.');
  });

  it('gives the text back when the host refuses a value', async () => {
    const { answer } = setup();
    press();
    await answer();
    type('code', 'OPEN');
    enter();
    await answer();
    type('code', 'OPEN');
    type('description', 'Again');
    enter();
    await answer();
    expect([box('code').value, box('description').value]).toEqual(['OPEN', 'Again']);
  });
});
