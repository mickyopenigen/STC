// #310: Generate SQL sends the host what is selected; nothing selected means the whole model.
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { exampleModel } from './examples.js';

afterEach(cleanup);

function setup(layer: ViewLayer = 'logical') {
  const posted: CanvasToHost[] = [];
  render(<Canvas state={{ type: 'state', version: 7, doc: exampleModel('product'), diagnostics: [], physicalStale: false }} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Generate SQL' });
  return { button, generate: () => (fireEvent.click(button()), posted.splice(0)) };
}
const box = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
const header = (id: string) => box(id).querySelector<HTMLElement>('.stc-node-header')!;

it('sends nothing, one and several selected objects, and says which it will do', () => {
  const { button, generate } = setup();
  expect(button().title).toContain('whole model');
  expect(generate()).toEqual([{ type: 'generateSql', ids: [] }]);
  fireEvent.click(header('obj_loan'));
  expect(button().title).toBe('Open the SQL for the selected object in a new tab');
  expect(generate()).toEqual([{ type: 'generateSql', ids: ['obj_loan'] }]);
  fireEvent.click(header('obj_account'), { shiftKey: true });
  expect(button().title).toBe('Open the SQL for the 2 selected objects in a new tab');
  expect(generate()).toEqual([{ type: 'generateSql', ids: ['obj_loan', 'obj_account'] }]);
});

it('a selected attribute counts as its object', () => {
  const { generate } = setup();
  fireEvent.click(box('obj_loan').querySelector('[data-attr]')!);
  expect(generate()).toEqual([{ type: 'generateSql', ids: ['obj_loan'] }]);
});

it('sends tables on the Physical layer', () => {
  const { button, generate } = setup('physical');
  fireEvent.click(header('tbl_loan'));
  expect(button().title).toContain('selected table');
  expect(generate()).toEqual([{ type: 'generateSql', ids: ['tbl_loan'] }]);
});
