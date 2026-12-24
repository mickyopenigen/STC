// #311: every name in one table. The canvas only sends what was typed as one message; the host renames and answers.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../src/App.js';
import type { CanvasToHost, HostToCanvas, RenameAllMessage, StateMessage } from '../src/protocol.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const doc = exampleModel('product');
const state: StateMessage = { type: 'state', version: 7, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false };

function setup(open = true) {
  const posted: CanvasToHost[] = [];
  let send: (m: HostToCanvas) => void = () => {};
  const subscribe = (listener: (m: HostToCanvas) => void) => {
    send = (m) => act(() => listener(m));
    return () => {};
  };
  render(<App host={{ post: (m) => void posted.push(m) }} subscribe={subscribe} />);
  send(state);
  if (open) fireEvent.click(namesButton());
  return { send, posted, sent: () => posted.filter((m): m is RenameAllMessage => m.type === 'renameAll') };
}
const namesButton = () => screen.getByRole('button', { name: 'Names' });
const fields = () => screen.getAllByLabelText<HTMLInputElement>(/^New name for /);
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(`New name for ${name}`);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const table = () => screen.queryByRole('form', { name: 'Names' });
const apply = () => fireEvent.click(screen.getByRole('button', { name: 'Rename all' }));

describe('the table of names', () => {
  it('opens when the host asks, with an empty line for every object, attribute and relationship', () => {
    const { send } = setup(false);
    expect(table()).toBeNull();
    send({ type: 'show', view: 'names' });
    expect(fields()).toHaveLength(doc.objects.length + doc.objects.flatMap((o) => o.attributes).length + doc.relationships.length);
    expect(document.activeElement).toBe(fields()[0]);
    expect(fields().every((i) => !i.value && !i.placeholder)).toBe(true); // no suggested names
  });

  it('Enter goes to the next line and from the last one to the button; Ctrl+Enter sends everything as one message', () => {
    const { sent, posted } = setup();
    fireEvent.keyDown(fields()[0]!, { key: 'Enter' });
    expect(document.activeElement).toBe(fields()[1]);
    fireEvent.keyDown(fields().at(-1)!, { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename all' }));
    expect(sent()).toEqual([]);

    type('object Loan', ' Loan agreement ');
    type('Principal in Loan', 'Amount borrowed');
    type('object Account', 'Account'); // the name it already has
    fireEvent.keyDown(field('object Loan'), { key: 'Enter', ctrlKey: true });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.baseVersion).toBe(7);
    expect(sent()[0]!.rows.map((r) => [r.old, r.name]).sort()).toEqual([
      ['att_principal', 'Amount borrowed'],
      ['obj_loan', 'Loan agreement'],
    ]);
    expect(posted.filter((m) => m.type === 'ops')).toEqual([]); // the canvas has no rename logic of its own
  });

  it('shows an error next to its line, moves there and keeps everything that was typed', () => {
    const { send, sent } = setup();
    type('object Loan', 'Account');
    type('Principal in Loan', 'Amount borrowed');
    apply();
    const { line } = sent()[0]!.rows.find((r) => r.old === 'obj_loan')!;
    send({ type: 'renamed', errors: [{ line, message: 'Two objects would be called Account.' }] });
    expect(field('object Loan').getAttribute('aria-invalid')).toBe('true');
    expect(field('object Loan').closest('tr')!.textContent).toContain('Two objects would be called Account.');
    expect(document.activeElement).toBe(field('object Loan'));
    expect(screen.getByRole('alert').textContent).toBe('Nothing was renamed. One line has a problem.');
    expect([field('object Loan').value, field('Principal in Loan').value]).toEqual(['Account', 'Amount borrowed']);
  });

  it('Escape closes it and the Names button brings back what was typed; a rename clears it', () => {
    const { send } = setup();
    type('object Loan', 'Loan agreement');
    fireEvent.keyDown(field('object Loan'), { key: 'Escape' });
    expect(table()).toBeNull();
    expect(document.activeElement).toBe(namesButton());
    fireEvent.click(namesButton());
    expect(field('object Loan').value).toBe('Loan agreement');
    apply();
    send({ type: 'renamed', errors: [] });
    expect(table()).toBeNull();
    screen.getByText('Renamed 1 name. Undo reverts all.');
    fireEvent.click(namesButton()); // the old answer does not close it again
    expect(field('object Loan').value).toBe('');
  });

  it('says so when nothing was typed, and sends nothing', () => {
    const { sent } = setup();
    apply();
    expect(screen.getByRole('alert').textContent).toBe('Type a new name on at least one line first.');
    expect(sent()).toEqual([]);
  });
});
