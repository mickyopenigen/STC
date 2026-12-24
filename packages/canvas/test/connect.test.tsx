// Drag-to-connect (#81): each gesture resolves to logical ends and posts one batch that core accepts and
// physicalizes to an FK column. Physical-layer gestures compile to the same logical ops (D23).
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider, useConnection, useOptionsStore, type ConnectionInProgress } from '@xyflow/react';
import { applyText, physicalize, setIdentifying, type Diagnostic } from '@stc/core';
import type { ModelDoc, ModelObject, ModelOpBatch } from '@stc/schema';
import { AddRelationship } from '../src/components/AddRelationship.js';
import { Canvas, CancelConnectOnEscape } from '../src/components/Canvas.js';
import { connect } from '../src/edit/ops.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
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
  it('child and parent table: 1:N with the parent on the one side and required, no pattern; physicalizes to an FK column', () => {
    const g = buildGraph(product, 'logical');
    const ops = connect(product, connectEnd(g, 'obj_loan')!, connectEnd(g, 'obj_account')!);
    expect(ops).toEqual([{ op: 'addRelationship', id: 'rel_loan_account', name: 'Loan Account', from: 'obj_account', to: 'obj_loan', cardinality: '1:N', fromOptional: true, toOptional: false }]);
    const t = loanTable(apply(product, ops));
    expect(t.foreignKeys).toMatchObject([{ realizes: 'rel_loan_account', references: { table: 'tbl_account' } }]);
    // A required parent (#220): the FK column is NOT NULL.
    expect(t.columns.find((c) => c.id === t.foreignKeys![0]!.columns[0])!.nullable).toBe(false);
  });

  it('attribute → key: the relationship and the fkOf declaration in one batch; the attribute becomes the FK column', () => {
    const g = buildGraph(product, 'logical');
    const ops = connect(product, connectEnd(g, 'obj_loan', 'att_product_type')!, connectEnd(g, 'obj_account', 'att_account_number')!);
    expect(ops).toEqual([
      { op: 'addRelationship', id: 'rel_loan_account', name: 'Loan Account', from: 'obj_account', to: 'obj_loan', cardinality: '1:N', fromOptional: true, toOptional: false },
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

describe('drop resolution (#116)', () => {
  /** A host that applies what the canvas posts, as VS Code's does. */
  function Live({ layer, posted, doc = product }: { layer: 'logical' | 'physical'; posted: CanvasToHost[]; doc?: ModelDoc }) {
    const [state, setState] = useState<StateMessage>({ type: 'state', version: 1, doc, diagnostics: [], physicalStale: false });
    // A new empty list with each state, as App passes it.
    const [rejected, setRejected] = useState<Diagnostic[]>([]);
    const post = (m: CanvasToHost) => {
      posted.push(m);
      if (m.type !== 'ops') return;
      setRejected([]);
      setState((s) => ({ ...s, version: s.version + 1, doc: apply(s.doc!, m.ops) }));
    };
    return <Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post }} rejected={rejected} />;
  }
  const DOT = '.stc-node > .react-flow__handle-right';
  /** A real handle drag in jsdom: React Flow resolves the drop through elementFromPoint, stubbed to `under`. */
  function dragTo(layer: 'logical' | 'physical', from: string, under: (c: HTMLElement) => Element | null, handle = DOT, doc = product): CanvasToHost[] {
    const posted: CanvasToHost[] = [];
    // Measure the observed nodes once the flow has mounted, so React Flow knows the handle a drag starts from.
    const stub = globalThis.ResizeObserver;
    const measure: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(target: Element) {
        measure.push(() => this.cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    };
    const { container } = render(<Live layer={layer} posted={posted} doc={doc} />);
    globalThis.ResizeObserver = stub;
    // A pane big enough that onlyRenderVisibleElements keeps every node mounted.
    const size = Object.getOwnPropertyDescriptors(HTMLElement.prototype);
    Object.defineProperties(HTMLElement.prototype, { offsetHeight: { get: () => 5000, configurable: true }, offsetWidth: { get: () => 5000, configurable: true } });
    act(() => measure.forEach((m) => m()));
    Object.defineProperties(HTMLElement.prototype, { offsetHeight: size.offsetHeight!, offsetWidth: size.offsetWidth! });
    const hit = under(container);
    const before = document.elementFromPoint;
    document.elementFromPoint = () => hit;
    try {
      fireEvent.mouseDown(container.querySelector(`.react-flow__node[data-id="${from}"] ${handle}`)!, { clientX: 0, clientY: 0 });
      fireEvent.mouseMove(document, { clientX: 50, clientY: 50 });
      fireEvent.mouseUp(document, { clientX: 50, clientY: 50 });
    } finally {
      document.elementFromPoint = before;
    }
    return posted;
  }
  const inNode = (id: string, sel: string) => (c: HTMLElement) => c.querySelector(`.react-flow__node[data-id="${id}"] ${sel}`);
  const ops = (posted: CanvasToHost[]) => posted.flatMap((m) => (m.type === 'ops' ? m.ops : []));

  const loanOfAccount = connect(product, { object: 'obj_loan' }, { object: 'obj_account' });
  const accountKey = '[data-attr="att_account_number"] ~ .react-flow__handle-left';
  const loanRow = '[data-attr="att_product_type"] ~ .react-flow__handle-right';

  it('object to object: the object the drag starts from is stored as the one side (#210)', () => {
    const posted = ops(dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name')));
    expect(posted).toEqual(loanOfAccount);
    expect(posted[0]).toMatchObject({ from: 'obj_account', to: 'obj_loan' });
  });

  it('either dot of the start object, and a drop exactly on a row, mean the same', () => {
    expect(ops(dragTo('logical', 'obj_account', inNode('obj_loan', loanRow), '.stc-node > .react-flow__handle-left'))).toEqual(loanOfAccount);
    cleanup();
    expect(ops(dragTo('logical', 'obj_loan', inNode('obj_account', accountKey)))).toEqual(connect(product, { object: 'obj_account' }, { object: 'obj_loan' }));
  });

  it('from an attribute row: that attribute is the FK of the object it is dropped on', () => {
    const child = { object: 'obj_loan', attr: 'att_product_type' };
    expect(ops(dragTo('logical', 'obj_loan', inNode('obj_account', '.stc-row-name'), loanRow))).toEqual(connect(product, child, { object: 'obj_account' }));
    cleanup();
    expect(ops(dragTo('logical', 'obj_loan', inNode('obj_account', accountKey), loanRow))).toEqual(connect(product, child, { object: 'obj_account', attr: 'att_account_number' }));
  });

  it('a drop back on the start node or on empty canvas posts nothing', () => {
    expect(dragTo('logical', 'obj_loan', inNode('obj_loan', '.stc-row-name'))).toEqual([]);
    expect(dragTo('logical', 'obj_loan', () => null)).toEqual([]);
  });

  it('physical: table dot onto a table body is object level, with no fkOf', () => {
    const posted = ops(dragTo('physical', 'tbl_account', inNode('tbl_loan', '.stc-row-name')));
    expect(posted).toEqual(loanOfAccount);
    expect(JSON.stringify(posted)).not.toMatch(/fkOf/);
  });

  describe('the new link’s sentence (#210)', () => {
    const popover = () => screen.queryByRole('dialog', { name: 'New relationship' });
    const count = (label: string) => screen.getByLabelText<HTMLSelectElement>(label).value;

    it('opens focused after the drop, says who has what, and edits the link', () => {
      const posted = dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'));
      expect(document.activeElement).toBe(popover());
      expect(popover()!.textContent).toContain('Swap if each Loan has many Account.');
      expect([count('How many Loan each Account has'), count('How many Account each Loan belongs to')]).toEqual(['zero or more', 'exactly one']);
      fireEvent.change(screen.getByLabelText('How many Account each Loan belongs to'), { target: { value: 'at most one' } });
      expect(ops(posted).at(-1)).toEqual({ op: 'updateRelationship', id: 'rel_loan_account', set: { toOptional: true } });
      expect(popover()).not.toBeNull();
    });

    it('opens clear of the boxes, so the dots under the drop take the next drag (#301)', () => {
      const real = HTMLElement.prototype.getBoundingClientRect;
      HTMLElement.prototype.getBoundingClientRect = function () {
        return this.matches('.stc-flow') ? new DOMRect(0, 0, 1000, 800) : this.matches('.react-flow__node') ? new DOMRect(0, 0, 240, 800) : real.call(this);
      };
      try {
        dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name')); // dropped at 50,50
      } finally {
        HTMLElement.prototype.getBoundingClientRect = real;
      }
      expect(popover()!.style.left).toContain('260px');
    });

    it('Swap direction trades the objects, keeps the counts and moves a required FK', () => {
      const posted = dragTo('logical', 'obj_loan', inNode('obj_account', '.stc-row-name'));
      fireEvent.click(screen.getByRole('button', { name: 'Swap direction' }));
      expect([count('How many Loan each Account has'), count('How many Account each Loan belongs to')]).toEqual(['zero or more', 'exactly one']);
      const t = loanTable(apply(product, ops(posted) as ModelOpBatch));
      expect(t.foreignKeys).toMatchObject([{ references: { table: 'tbl_account' } }]);
      expect(t.columns.find((c) => c.id === t.foreignKeys![0]!.columns[0])!.nullable).toBe(false);
    });

    describe("part of the child's key (#299)", () => {
      const tick = (child = 'Loan') => screen.getByRole<HTMLInputElement>('checkbox', { name: `Part of ${child}'s key` });
      const note = () => document.getElementById(tick().getAttribute('aria-describedby')!)!.textContent;

      it('starts unticked; ticking is one batch and the box stays open; unticking gives the table it had before', () => {
        const posted = dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'));
        expect([tick().checked, tick().disabled]).toEqual([false, false]);
        const drawn = apply(product, ops(posted) as ModelOpBatch);
        tick().focus();
        fireEvent.click(tick());
        expect(posted).toHaveLength(2);
        expect(ops(posted).slice(1)).toEqual(setIdentifying(drawn, 'rel_loan_account', true));
        expect([tick().checked, document.activeElement === tick()]).toEqual([true, true]);
        expect(loanTable(apply(product, ops(posted) as ModelOpBatch)).primaryKey).toHaveLength(2);
        fireEvent.click(tick());
        expect(posted).toHaveLength(3);
        expect([tick().checked, popover() !== null]).toEqual([false, true]);
        const [before, after] = [loanTable(drawn), loanTable(apply(product, ops(posted) as ModelOpBatch))];
        expect(after.primaryKey).toEqual(before.primaryKey);
        const shape = (t: typeof before) => t.columns.map((c) => `${c.name} ${c.physicalType} ${c.nullable}`).sort();
        expect(shape(after)).toEqual(shape(before));
      });

      it('names the new child after a swap', () => {
        const posted = dragTo('logical', 'obj_loan', inNode('obj_account', '.stc-row-name'));
        expect(tick('Account').checked).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Swap direction' }));
        fireEvent.click(tick('Loan'));
        expect(tick('Loan').checked).toBe(true);
        expect(loanTable(apply(product, ops(posted) as ModelOpBatch)).primaryKey).toHaveLength(2);
      });

      it('is off, with the reason, for a many-to-many link and for a parent without a key', () => {
        dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'));
        fireEvent.change(screen.getByLabelText('How many Account each Loan belongs to'), { target: { value: 'zero or more' } });
        expect([tick().disabled, note()]).toEqual([true, "A table of its own links Account and Loan, so neither holds the other's key."]);
        cleanup();
        const keyless = structuredClone(product);
        keyless.settings.surrogateKey = { strategy: 'none' };
        const account = keyless.objects.find((o) => o.id === 'obj_account')!;
        delete account.physicalization;
        for (const a of account.attributes) delete a.keyRole;
        dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'), DOT, keyless);
        expect([tick().disabled, note()]).toEqual([true, 'Account has no key yet. Give it a primary key attribute first.']);
      });
    });

    it('Swap is off, with the reason, when the drag started from an attribute row', () => {
      dragTo('logical', 'obj_loan', inNode('obj_account', '.stc-row-name'), loanRow);
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Swap direction' }).disabled).toBe(true);
    });

    it('Escape or a press elsewhere closes it, posting nothing; Delete in it deletes nothing', () => {
      for (const dismiss of [() => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }), () => fireEvent.pointerDown(document.body)]) {
        const posted = dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'));
        fireEvent.keyDown(popover()!, { key: 'Delete' });
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Swap direction' }));
        expect(popover()).not.toBeNull();
        dismiss();
        expect(popover()).toBeNull();
        expect(posted).toHaveLength(1);
        cleanup();
      }
    });
  });

  describe('a link that repeats one, or links an object to itself, asks first (#211)', () => {
    const linked = apply(product, loanOfAccount);
    const question = () => screen.queryByRole('alertdialog');
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    it('a drag names the existing link; yes posts it and shows its sentence', () => {
      const posted = dragTo('logical', 'obj_account', inNode('obj_loan', '.stc-row-name'), DOT, linked);
      expect(posted).toEqual([]);
      expect(question()!.textContent).toContain('Loan and Account are already linked by “Loan Account”.');
      expect(document.activeElement!.textContent).toBe('Cancel');
      press('Add another relationship');
      expect(ops(posted)).toMatchObject([{ op: 'addRelationship', id: 'rel_loan_account_2' }]);
      expect(question()).toBeNull();
      expect(screen.getByRole('dialog', { name: 'New relationship' })).toBeTruthy();
    });

    it('the opposite direction asks too; Cancel or Escape posts nothing', () => {
      for (const no of [() => press('Cancel'), () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })]) {
        const posted = dragTo('logical', 'obj_loan', inNode('obj_account', '.stc-row-name'), DOT, linked);
        expect(question()).not.toBeNull();
        no();
        expect(question()).toBeNull();
        expect(posted).toEqual([]);
        cleanup();
      }
    });

    it('the form asks before linking an object to itself, and gives the focus back', () => {
      const posted: CanvasToHost[] = [];
      const { container } = render(<Live layer="logical" posted={posted} />);
      fireEvent.doubleClick(container.querySelector('.react-flow__node[data-id="obj_loan"]')!);
      const input = screen.getByRole('combobox', { name: 'Loan references' });
      const addSelf = () => {
        fireEvent.change(input, { target: { value: 'loan' } });
        press('Add relationship');
      };
      addSelf();
      expect(question()!.textContent).toContain('Link Loan to itself?');
      expect(question()!.textContent).toContain('Left empty, the relationship is called “Loan Loan”.');
      press('Cancel');
      expect(posted).toEqual([]);
      expect(document.activeElement).toBe(input);
      addSelf();
      press('Link Loan to itself');
      expect(ops(posted)).toMatchObject([{ op: 'addRelationship', from: 'obj_loan', to: 'obj_loan', fromOptional: true, toOptional: true }]); // the top of a tree has no parent (#261)
      expect(document.activeElement).toBe(input);
    });

    describe('a self link asks for its name (#285)', () => {
      const field = () => screen.getByLabelText<HTMLInputElement>('What does the link mean?');
      const enter = (name: string) => fireEvent.change(field(), { target: { value: name } });
      const KEY = '[data-attr="att_loan_id"] ~ .react-flow__handle-left';
      const openForm = (doc = product) => {
        const posted: CanvasToHost[] = [];
        const { container } = render(<Live layer="logical" posted={posted} doc={doc} />);
        fireEvent.doubleClick(container.querySelector('.react-flow__node[data-id="obj_loan"]')!);
        fireEvent.change(screen.getByRole('combobox', { name: 'Loan references' }), { target: { value: 'loan' } });
        press('Add relationship');
        return posted;
      };

      it('the name, id and column are right from the start, in one batch; the panel shows its sentence', () => {
        const posted = openForm();
        expect(document.activeElement).toBe(field());
        enter('  Refinances ');
        press('Link Loan to itself');
        expect(posted).toHaveLength(1);
        expect(ops(posted)).toMatchObject([{ op: 'addRelationship', id: 'rel_refinances', name: 'Refinances', from: 'obj_loan', to: 'obj_loan' }]);
        expect(loanTable(apply(product, ops(posted) as ModelOpBatch)).columns.map((c) => c.name)).toContain('refinances_loan_id');
        expect(screen.getByRole('group', { name: 'New relationship' }).textContent).toContain('Added Refinances.');
      });

      it('left empty, the button keeps the usual name; Enter in the empty field and Escape post nothing', () => {
        const posted = openForm();
        enter('  ');
        expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false); // prevented, so the form is not submitted
        press('Link Loan to itself');
        expect(ops(posted)).toMatchObject([{ id: 'rel_loan_loan', name: 'Loan Loan' }]);
        cleanup();
        const none = openForm();
        enter('Refinances');
        expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
        fireEvent.keyDown(field(), { key: 'Escape' });
        expect([question(), none]).toEqual([null, []]);
        expect(screen.queryByRole('group', { name: 'New relationship' })).toBeNull();
      });

      it('a name already taken, or without a letter or digit, says so and posts nothing until it is changed', () => {
        const once = apply(product, [{ op: 'addRelationship', name: 'Refinances', from: 'obj_loan', to: 'obj_loan', cardinality: '1:N' }]);
        const posted = openForm(once);
        expect(question()!.textContent).toContain('Loan is already linked to itself by “Refinances”.');
        for (const [name, problem] of [['refinances!', 'too close to “Refinances”'], ['?', 'at least one letter or digit']] as const) {
          enter(name);
          press('Add another relationship');
          expect(screen.getByRole('alert').textContent).toContain(problem);
          expect(field().getAttribute('aria-invalid')).toBe('true');
        }
        expect(posted).toEqual([]);
        enter('Replaces');
        expect(screen.queryByRole('alert')).toBeNull();
        press('Add another relationship');
        expect(ops(posted)).toMatchObject([{ id: 'rel_replaces', name: 'Replaces' }]);
      });

      it('a drag asks too, and its sentence opens for the named link; from a row, the fkOf follows the new id', () => {
        for (const [from, fkOf] of [[DOT, []], [loanRow, [{ op: 'updateAttribute', id: 'att_product_type', set: { fkOf: { relationship: 'rel_refinances', attr: 'att_loan_id' } } }]]] as const) {
          const posted = dragTo('logical', 'obj_loan', inNode('obj_loan', KEY), from);
          expect(question()!.textContent!.includes('The foreign key column is named after what you enter.')).toBe(!fkOf.length);
          enter('Refinances');
          press('Link Loan to itself');
          expect(ops(posted)).toEqual([expect.objectContaining({ op: 'addRelationship', id: 'rel_refinances' }), ...fkOf]);
          expect(screen.getByRole('dialog', { name: 'New relationship' })).toBeTruthy();
          cleanup();
        }
      });

      it('on the physical layer it asks the same', () => {
        const posted = dragTo('physical', 'tbl_loan', inNode('tbl_loan', '.stc-row-handle.react-flow__handle-left'));
        enter('Refinances');
        press('Link Loan to itself');
        expect(ops(posted)).toMatchObject([{ id: 'rel_refinances' }]);
      });
    });

    it('after adding from the form, the sentence shows there and edits the link', () => {
      const posted: CanvasToHost[] = [];
      const { container } = render(<Live layer="logical" posted={posted} />);
      fireEvent.doubleClick(container.querySelector('.react-flow__node[data-id="obj_loan"]')!);
      fireEvent.change(screen.getByRole('combobox', { name: 'Loan references' }), { target: { value: 'Account' } });
      press('Add relationship');
      const group = screen.getByRole('group', { name: 'New relationship' });
      expect(group.textContent).toContain('Added Loan Account.');
      fireEvent.change(screen.getByLabelText('How many Account each Loan belongs to'), { target: { value: 'at most one' } });
      expect(ops(posted).at(-1)).toEqual({ op: 'updateRelationship', id: 'rel_loan_account', set: { toOptional: true } });
      press('Swap direction');
      expect(ops(posted).at(-1)).toMatchObject({ op: 'updateRelationship', set: { from: 'obj_loan', to: 'obj_account' } });
    });
  });
});

describe('the parent picker (#211)', () => {
  const named = (...names: string[]): ModelObject[] => names.map((name, i) => ({ ...product.objects[0]!, id: `obj_${i}`, name }));
  const objects = named('Loan Application', 'Bridge Loan', 'Loan', 'Customer');
  const doc = { ...product, objects, relationships: [] };
  const setup = () => {
    const added: string[] = [];
    render(<AddRelationship doc={doc} object={objects[3]!} onAdd={(id) => void added.push(id)} />);
    return { added, input: screen.getByRole<HTMLInputElement>('combobox', { name: 'Customer references' }), button: screen.getByRole<HTMLButtonElement>('button', { name: 'Add relationship' }) };
  };
  const shown = () => screen.queryAllByRole('option').map((o) => o.textContent);

  it('starts on a placeholder with the button off; the exact name comes first, then names starting with the text', () => {
    const { input, button } = setup();
    expect([input.value, input.placeholder, button.disabled]).toEqual(['', 'choose the parent', true]);
    fireEvent.click(input);
    expect(shown()).toEqual(objects.map((o) => o.name));
    fireEvent.change(input, { target: { value: 'lo' } });
    expect(shown()).toEqual(['Loan Application', 'Loan', 'Bridge Loan']);
    expect(button.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'loan' } });
    expect(shown()).toEqual(['Loan', 'Loan Application', 'Bridge Loan']);
  });

  it('typing Loan and Enter picks Loan and adds nothing yet; the button then adds it and clears the field', () => {
    const { added, input, button } = setup();
    fireEvent.change(input, { target: { value: 'Loan' } });
    // Not prevented, the Enter would submit the form.
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect([input.value, input.getAttribute('aria-expanded'), added.length]).toEqual(['Loan', 'false', 0]);
    fireEvent.click(button);
    expect(added).toEqual(['obj_2']);
    expect([input.value, button.disabled]).toEqual(['', true]);
  });

  it('arrow keys move the highlighted option, a click picks one, Escape closes only the list', () => {
    const { input, button } = setup();
    const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent;
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(active()).toBe('Loan Application');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(active()).toBe('Customer');
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    fireEvent.keyDown(input, { key: 'Escape' });
    window.removeEventListener('keydown', outer);
    expect([shown(), outer.mock.calls.length]).toEqual([[], 0]);
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('option', { name: 'Bridge Loan' }));
    expect([input.value, button.disabled]).toEqual(['Bridge Loan', false]);
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect([screen.getByRole('status').textContent, button.disabled]).toEqual(['No object has that name.', true]);
  });
});

describe('keyboard and Escape', () => {
  it('"Add relationship" in the properties panel posts the table → table batch', () => {
    const posted: CanvasToHost[] = [];
    const { container } = render(
      <Canvas state={{ type: 'state', version: 3, doc: product, diagnostics: [], physicalStale: false }} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />,
    );
    fireEvent.doubleClick(container.querySelector('.react-flow__node[data-id="obj_loan"]')!);
    fireEvent.change(screen.getByLabelText('Loan references'), { target: { value: 'Account' } });
    fireEvent.click(screen.getByText('Add relationship'));
    expect(posted).toEqual([{ type: 'ops', baseVersion: 3, ops: connect(product, { object: 'obj_loan' }, { object: 'obj_account' }) }]);
    expect(screen.queryByRole('dialog', { name: 'New relationship' })).toBeNull();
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
