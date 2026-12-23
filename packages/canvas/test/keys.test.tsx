// #145: how a relationship maps to FK columns, in the Keys section, on logical edges, during a connect drag and as
// PK/FK tags on physical columns, all in one wording (view/keys.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider, useOptionsStore, type ConnectionInProgress, type Edge, type EdgeProps } from '@xyflow/react';
import { applyText, physicalize } from '@stc/core';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { Canvas, CONNECT_HINT, ROW_HINT, ConnectHint, edgeInteraction } from '../src/components/Canvas.js';
import { CrowsFootEdge } from '../src/components/CrowsFootEdge.js';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
import { swapDirection } from '../src/edit/ops.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import { buildGraph, type EdgeData, type TableNodeData } from '../src/view/graph.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const product = exampleModel('product');
const customer = exampleModel('customer');

function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}

function panel(doc: ModelDoc, id = 'rel_account_loans') {
  const posted: ModelOpBatch[] = [];
  const selected: unknown[] = [];
  render(<PropertiesPanel doc={doc} selection={{ kind: 'relationship', id }} select={(s) => void selected.push(s)} emit={(ops) => void posted.push(ops)} />);
  const keys = () => screen.getByRole('region', { name: 'Keys' });
  return { posted, selected, keys };
}

describe('Keys section', () => {
  it('names who holds the FK and each column pair with its source (retail-lending Account → Loan)', () => {
    const { keys } = panel(product);
    expect(keys().textContent).toContain('Loan holds the foreign key.');
    expect(keys().textContent).toContain("loan.account_number → account.account_number (Account's business key), can be empty");
  });

  it('surrogate key, pinned name and fkOf-declared column', () => {
    const sk = { ...product, settings: { surrogateKey: { strategy: 'identity' as const } } };
    expect(panel(sk).keys().textContent).toContain("loan.account_sk → account.account_sk (Account's surrogate key)");
    cleanup();
    const pinned = apply(product, [{ op: 'setPhysicalization', target: 'rel_account_loans', physicalization: { params: { fkColumns: [{ end: 'from', attr: 'att_account_number', name: 'acct_no' }] } } }]);
    expect(panel(pinned).keys().textContent).toContain("loan.acct_no → account.account_number (Account's business key; name pinned)");
    cleanup();
    const declared = apply(product, [
      { op: 'addAttribute', objectId: 'obj_loan', name: 'Acct no', logicalType: 'string' },
      { op: 'updateAttribute', id: 'att_acct_no', set: { fkOf: { relationship: 'rel_account_loans' } } },
    ]);
    expect(panel(declared).keys().textContent).toContain("loan.acct_no → account.account_number (Account's business key; column is attribute Acct no)");
  });

  it('a column two relationships share, and columns named from the link', () => {
    const doc = apply(product, [
      { op: 'addObject', name: 'Statement', layers: ['logical'] },
      { op: 'addAttribute', objectId: 'obj_statement', name: 'Account number', logicalType: 'string' },
      { op: 'addAttribute', objectId: 'obj_statement', name: 'Statement no', logicalType: 'integer' },
      { op: 'updateAttribute', id: 'att_statement_no', set: { keyRole: 'primary' } },
      { op: 'addRelationship', name: 'gets', from: 'obj_account', to: 'obj_statement', cardinality: '1:N' },
      { op: 'updateAttribute', id: 'att_account_number_2', set: { keyRole: 'primary', fkOf: { relationship: 'rel_gets', attr: 'att_account_number' } } },
      { op: 'addRelationship', name: 'lists', from: 'obj_statement', to: 'obj_loan', cardinality: '1:N' },
    ]);
    expect(panel(doc).keys().textContent).toContain('loan.account_number → account.account_number (Account\'s business key; shared with "lists")');
    const physical = buildGraph({ ...doc, physical: physicalize(doc).physical }, 'physical').nodes.find((n) => n.id === 'tbl_loan')!.data as TableNodeData;
    const tag = physical.columns.find((c) => c.name === 'account_number')!.fkTo!;
    expect(tag.title.split('\n')).toHaveLength(2);
    cleanup();
    const twice = apply(product, [{ op: 'addRelationship', name: 'guarantees', from: 'obj_account', to: 'obj_loan', cardinality: '1:N' }]);
    expect(panel(twice, 'rel_guarantees').keys().textContent).toContain("loan.guarantees_account_number → account.account_number (Account's business key; named from the link)");
  });

  describe("part of the child's key (D75)", () => {
    const box = () => screen.getByRole<HTMLInputElement>('checkbox', { name: "Part of Loan's key" });
    const note = () => document.getElementById(box().getAttribute('aria-describedby')!)!.textContent;
    const click = (doc: ModelDoc): ModelDoc => {
      const { posted } = panel(doc);
      fireEvent.click(box());
      expect(posted).toHaveLength(1);
      cleanup();
      return apply(doc, posted[0]!);
    };

    it('turns on and off in one batch each', () => {
      panel(product);
      expect(box().checked).toBe(false);
      expect(note()).toContain("Account's key becomes part of Loan's key");
      cleanup();
      const on = click(product);
      expect(physicalize(on).physical.find((p) => p.id === 'tbl_loan')!.primaryKey).toHaveLength(2);
      panel(on);
      expect(box().checked).toBe(true);
      cleanup();
      const off = click(on);
      panel(off);
      expect(box().checked).toBe(false);
      expect(screen.getByRole('region', { name: 'Keys' }).textContent).toContain('column is attribute Account number');
    });

    it('partly: says so, and a click adds the rest', () => {
      const branch = apply(product, [
        { op: 'addAttribute', objectId: 'obj_account', name: 'Branch no', logicalType: 'integer' },
        { op: 'updateAttribute', id: 'att_branch_no', set: { keyRole: 'primary' } },
        { op: 'addAttribute', objectId: 'obj_loan', name: 'Branch no', logicalType: 'integer', fields: { keyRole: 'primary', fkOf: { relationship: 'rel_account_loans', attr: 'att_branch_no' } } },
      ]);
      panel(branch);
      expect([box().checked, box().indeterminate, box().disabled]).toEqual([false, true, false]);
      expect(note()).toBe("Only some of Account's key is part of Loan's key now. Click to add the rest.");
      cleanup();
      panel(click(branch));
      expect([box().checked, box().indeterminate]).toEqual([true, false]);
    });

    it('disabled with the reason; a child with only inherited key columns gets a note', () => {
      const noKey = structuredClone(product);
      for (const x of noKey.objects.find((o) => o.id === 'obj_account')!.attributes) delete x.keyRole;
      panel(noKey);
      expect(box().disabled).toBe(true);
      expect(note()).toMatch(/Account/);
      expect(note()).not.toMatch(/(obj|att|rel)_|D75/);
      cleanup();
      const inherited = apply(product, product.objects.find((o) => o.id === 'obj_loan')!.attributes.filter((x) => x.keyRole === 'primary').map((x) => ({ op: 'updateAttribute' as const, id: x.id, unset: ['keyRole' as const] })));
      panel(click(inherited));
      expect(note()).toBe('Each Account can have only one Loan until Loan also has a key attribute of its own.');
    });
  });

  it('M:N: the bridge table holds an FK to each end', () => {
    const t = panel(customer, 'rel_customer_address').keys().textContent;
    expect(t).toContain('Neither object holds a foreign key: table customer_address links them');
    expect(t).toContain("customer_address.customer_sk → customer.customer_sk (Customer's surrogate key)");
    expect(t).toContain("customer_address.address_id → address.address_id (Address's business key)");
  });

  it("links to the parent's key settings", () => {
    const { selected } = panel(product);
    fireEvent.click(screen.getByRole('button', { name: "Change Account's key or surrogate key" }));
    expect(selected).toEqual([{ kind: 'object', id: 'obj_account' }]);
  });

  it('Swap direction swaps the ends and their optionality in one batch, which core accepts', () => {
    const doc = apply(product, [{ op: 'updateRelationship', id: 'rel_account_loans', set: { toOptional: false } }]);
    const { posted } = panel(doc);
    fireEvent.click(screen.getByRole('button', { name: 'Swap direction' }));
    expect(posted).toEqual([[{ op: 'updateRelationship', id: 'rel_account_loans', set: { from: 'obj_loan', to: 'obj_account', fromOptional: false }, unset: ['toOptional'] }]]);
    const after = apply(doc, posted[0]!);
    expect(after.relationships[0]).toMatchObject({ from: 'obj_loan', to: 'obj_account', fromOptional: false });
    expect(after.relationships[0]!.toOptional).toBeUndefined();
    expect(swapDirection(after.relationships[0]!)).toEqual([{ op: 'updateRelationship', id: 'rel_account_loans', set: { from: 'obj_account', to: 'obj_loan', toOptional: false }, unset: ['fromOptional'] }]);
  });

  it('Swap direction is off while an attribute declares the FK (core would refuse: FK_ATTRIBUTE_INVALID)', () => {
    const declared = apply(product, [
      { op: 'addAttribute', objectId: 'obj_loan', name: 'Acct no', logicalType: 'string' },
      { op: 'updateAttribute', id: 'att_acct_no', set: { fkOf: { relationship: 'rel_account_loans' } } },
    ]);
    const { posted } = panel(declared);
    const swap = screen.getByRole('button', { name: 'Swap direction' }) as HTMLButtonElement;
    expect(swap.disabled).toBe(true);
    expect(swap.getAttribute('aria-describedby') && document.getElementById(swap.getAttribute('aria-describedby')!)!.textContent).toContain('Acct no is declared');
    fireEvent.click(swap);
    expect(posted).toEqual([]);
    // Matching core: the swapped batch is rejected.
    expect(applyText('model', JSON.stringify(declared), swapDirection(declared.relationships[0]!)).ok).toBe(false);
  });
});

describe('logical edge tooltip', () => {
  it('says which end holds the FK and via which column', () => {
    const e = buildGraph(product, 'logical').edges[0]!;
    expect(e.data).toMatchObject({ title: 'Each Account has many Loan; each Loan belongs to one Account.\nLoan holds the foreign key: Loan → Account via account_number' });
    expect(edgeInteraction(e)).toMatchObject({ ariaLabel: 'Account loans. Each Account has many Loan; each Loan belongs to one Account.\nLoan holds the foreign key: Loan → Account via account_number' });
    // jsdom does not lay out React Flow edges, so render the edge itself.
    const { container } = render(
      <ReactFlowProvider>
        <svg>
          <CrowsFootEdge {...({ id: e.id, source: e.source, target: e.target, sourceX: 0, sourceY: 0, targetX: 200, targetY: 0, data: e.data } as unknown as EdgeProps<Edge<EdgeData>>)} />
        </svg>
      </ReactFlowProvider>,
    );
    expect(container.querySelector('g > title')!.textContent).toBe('Each Account has many Loan; each Loan belongs to one Account.\nLoan holds the foreign key: Loan → Account via account_number');
  });
});

describe('connect hint', () => {
  it('shows only while a connect drag is in progress, and says which end becomes what', () => {
    let start: (fromHandle: object | null) => void = () => {};
    function Probe() {
      const update = useOptionsStore((s) => s.updateConnection);
      const p = { x: 0, y: 0 };
      start = (fromHandle) => update({ inProgress: true, isValid: null, from: p, to: p, pointer: p, fromHandle, toHandle: null, fromNode: null, toNode: null, fromPosition: 'right', toPosition: 'left' } as unknown as ConnectionInProgress);
      return null;
    }
    render(
      <ReactFlowProvider>
        <ConnectHint />
        <Probe />
      </ReactFlowProvider>,
    );
    expect(screen.queryByText(CONNECT_HINT)).toBeNull();
    act(() => start({ id: null, type: 'source' }));
    expect(screen.getByRole('status').textContent).toBe(CONNECT_HINT);
    act(() => start({ id: 'att_x', type: 'source' }));
    expect(screen.getByRole('status').textContent).toBe(ROW_HINT);
  });
});

describe('physical key tags', () => {
  const cols = (doc: ModelDoc, table: string) => (buildGraph(doc, 'physical', { registry: exampleRegistry }).nodes.find((n) => n.id === table)!.data as TableNodeData).columns;

  it('PK tooltips say what the key is and what references it, or that nothing does yet', () => {
    expect(cols(customer, 'tbl_customer').find((c) => c.name === 'customer_sk')!.pkTitle).toBe(
      'Surrogate key (Number), one per version (scd2). Referenced by: customer_address.customer_sk, holds.customer_sk',
    );
    const hashed = { ...customer, settings: { ...customer.settings, surrogateKey: { strategy: 'hash' as const } } };
    expect(cols(hashed, 'tbl_customer').find((c) => c.name === 'customer_sk')!.pkTitle).toMatch(/^Surrogate key \(Hash\), one per version/);
    expect(cols(product, 'tbl_loan').find((c) => c.name === 'loan_id')!.pkTitle).toBe('Business key. Not referenced by any table yet');
    expect(cols(product, 'tbl_loan').find((c) => c.name === 'principal')!.pkTitle).toBeUndefined();
  });

  it('FK tags name the target, with the relationship and every column pair in the tooltip', () => {
    expect(cols(product, 'tbl_loan').find((c) => c.name === 'account_number')!.fkTo).toEqual({
      table: 'tbl_account',
      text: 'account.account_number',
      title: 'Relationship Account loans: loan.account_number → account.account_number',
    });
    const composite = apply(product, [{ op: 'updateAttribute', id: 'att_opened_on', set: { keyRole: 'primary', nullable: false } }]);
    // The physical layer the host would store (D63).
    const doc = { ...composite, physical: physicalize(composite).physical };
    const fk = cols(doc, 'tbl_loan').find((c) => c.name === 'opened_on')?.fkTo;
    expect(fk?.title).toBe('Relationship Account loans: loan.account_number → account.account_number; loan.opened_on → account.opened_on');
  });

  function setup(doc: ModelDoc) {
    const posted: CanvasToHost[] = [];
    const state: StateMessage = { type: 'state', version: 1, doc, diagnostics: [], registry: exampleRegistry, physicalStale: false };
    const view = render(<Canvas state={state} layer="physical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
    const node = (id: string) => view.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
    return { posted, node, view };
  }

  it('renders PK and FK tags; clicking an FK tag selects and centres the referenced table, posting nothing', () => {
    const { node, posted, view } = setup(customer);
    const pk = node('tbl_customer').querySelector<HTMLElement>('.stc-key-tag-pk')!;
    expect(pk.textContent).toBe('PK');
    expect(pk.title).toContain('Referenced by: customer_address.customer_sk');
    const tag = [...node('tbl_customer_address').querySelectorAll<HTMLButtonElement>('button.stc-key-tag-fk')].find((b) => b.textContent === 'FK → customer.customer_sk')!;
    expect(tag.title).toBe('Relationship Customer address: customer_address.customer_sk → customer.customer_sk');
    fireEvent.click(tag);
    // Selected, so focus mode highlights it; jsdom measures no nodes, so the centring (fitView) is checked by the walkthrough (fk-tags).
    expect(node('tbl_customer').classList.contains('selected')).toBe(true);
    expect(view.container.querySelectorAll('.stc-focus').length).toBeGreaterThan(0);
    expect(posted).toEqual([]);
  });
});
