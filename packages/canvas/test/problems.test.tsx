// #89: diagnostics on the canvas: badges, the Problems drawer, revealing an element and quick-fix buttons.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyOps, load, modelKind, physicalize, physicalizeText, serialize, setIdentifying, validateText, type Diagnostic } from '@stc/core';
import type { ModelDoc, ModelOpBatch } from '@stc/schema';
import { Canvas } from '../src/components/Canvas.js';
import type { CanvasToHost, StateMessage } from '../src/protocol.js';
import type { ViewLayer } from '../src/view/graph.js';
import { problemCounts, problemHint, problemTarget, problemText, fixTitle, where } from '../src/view/problems.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

const doc = exampleModel('customer');
const d = (severity: Diagnostic['severity'], path: string, extra: Partial<Diagnostic> = {}): Diagnostic =>
  ({ code: severity === 'error' ? 'VVL_UNKNOWN' : 'NAMING_STYLE', severity, path, objectId: null, message: `${severity} at ${path}`, hint: `hint for ${path}`, ...extra }) as Diagnostic;

const attrError = d('error', '/objects/0/attributes/1/vvlRef', { fixes: [{ title: 'Run stc physicalize', ops: [], physicalize: true }] });
const relWarning = d('warning', '/relationships/0/name');
const tableWarning = d('warning', '/physical/0/name');
const modelWarning = d('warning', '/settings/naming');

function setup(diagnostics: Diagnostic[], layer: ViewLayer = 'logical') {
  const posted: CanvasToHost[] = [];
  const state: StateMessage = { type: 'state', version: 7, doc, diagnostics, registry: exampleRegistry, physicalStale: false };
  const view = render(<Canvas state={state} layer={layer} onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
  const drawer = () => view.container.querySelector<HTMLDetailsElement>('details.stc-problems');
  const badges = (id: string) =>
    [...view.container.querySelectorAll(`.react-flow__node[data-id="${id}"] .stc-problem-badge`)].map((b) => b.getAttribute('aria-label'));
  return { posted, drawer, badges, ...view };
}

describe('problemTarget / problemCounts', () => {
  it('maps paths to the object, attribute, relationship or table they point into, else the model', () => {
    expect(problemTarget(doc, attrError)).toEqual({ element: 'obj_address', group: 'Address', selection: { kind: 'attribute', id: 'att_line_1' } });
    expect(problemTarget(doc, relWarning)).toEqual({ element: 'rel_customer_address', group: 'Customer address', selection: { kind: 'relationship', id: 'rel_customer_address' } });
    expect(problemTarget(doc, tableWarning)).toEqual({ element: 'tbl_address', group: 'address', selection: null });
    expect(problemTarget(doc, modelWarning)).toEqual({ element: null, group: 'Model', selection: null });
    expect(problemTarget(doc, { ...modelWarning, objectId: 'obj_customer' }).element).toBe('obj_customer');
  });

  it('counts errors and warnings per node and edge id', () => {
    const counts = problemCounts(doc, [attrError, d('warning', '/objects/0'), relWarning, modelWarning]);
    expect(Object.fromEntries(counts)).toEqual({ obj_address: { errors: 1, warnings: 1 }, rel_customer_address: { errors: 0, warnings: 1 } });
  });
});

describe('a parent with history whose key is part of the child\'s key (D75)', () => {
  const texts = (ops: ModelOpBatch): string[] => {
    const history = applyOps(exampleModel('product'), [{ op: 'setPhysicalization', target: 'obj_account', physicalization: { pattern: '1:1', history: 'scd2' } }, ...ops], modelKind);
    if (!history.ok) throw new Error(JSON.stringify(history.errors));
    const on = applyOps(history.doc, setIdentifying(history.doc, 'rel_account_loans', true), modelKind);
    if (!on.ok) throw new Error(JSON.stringify(on.errors));
    const found = physicalize(on.doc).diagnostics.filter((x) => x.code === 'SCD2_FK_BUSINESS_KEY');
    return found.map((x) => `${problemText(on.doc, x)} ${problemHint(on.doc, x)}`);
  };

  it('explains the join, with and without history on the child, and never advises the surrogate key', () => {
    const [plain] = texts([]);
    expect(plain).toContain("pick Account's current version, or the one valid on a date");
    const [both] = texts([{ op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1', history: 'scd2' } }]);
    expect(both).toContain('filter both tables to the same point in time');
    for (const text of [plain, both]) expect(text).not.toMatch(/surrogate|(obj|rel|att)_|D75/);
  });
});

describe('canvas problems', () => {
  it('badges nodes (warnings too) and lists every diagnostic with its hint, grouped by element, model-level last', () => {
    const { drawer, badges } = setup([modelWarning, attrError, relWarning, d('warning', '/objects/1')]);
    expect(badges('obj_address')).toEqual(['1 error']);
    expect(badges('obj_customer')).toEqual(['1 warning']);
    expect(drawer()?.open).toBe(true); // errors open it
    expect([...drawer()!.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Address', 'Customer address', 'Customer', 'Model']);
    for (const at of ['Model settings › naming', 'Address › Line 1 › Code list', 'Customer address › Name']) expect(within(drawer()!).getByText(`Fix: hint for ${at}`)).toBeTruthy();
    expect(within(drawer()!).getByTitle('Address › Line 1 › Code list')).toBeTruthy(); // not a JSON pointer
    expect(document.querySelector('.stc-banner-error')).toBeNull(); // the drawer replaces the error banner
  });

  it('badges physical tables', () => {
    expect(setup([tableWarning], 'physical').badges('tbl_address')).toEqual(['1 warning']);
  });

  it('starts collapsed with only warnings, and shows nothing without diagnostics', () => {
    expect(setup([relWarning]).drawer()?.open).toBe(false);
    cleanup();
    expect(setup([]).drawer()).toBeNull();
  });

  it('stays collapsed for objects without attributes yet, with the count and badge shown; any other error opens it (D78)', () => {
    const empty = d('error', '/objects/1', { code: 'TABLE_NO_COLUMNS' });
    const drift = d('error', '/physical', { code: 'PHYSICAL_DRIFT' });
    const { drawer, badges } = setup([empty, drift]);
    expect(drawer()?.open).toBe(false);
    expect(within(drawer()!).getByLabelText('2 errors')).toBeTruthy();
    expect(badges('obj_customer')).toEqual(['1 error']);
    for (const other of [[drift], [empty, attrError]]) {
      cleanup();
      expect(setup(other).drawer()?.open).toBe(true);
    }
  });

  it('clicking a problem selects its element and opens the properties panel at the attribute', () => {
    setup([attrError]);
    fireEvent.click(screen.getByRole('button', { name: /VVL_UNKNOWN/ }));
    const dialog = screen.getByRole('dialog', { name: 'Properties' });
    expect(dialog).toBeTruthy();
    expect(document.querySelector('.react-flow__node[data-id="obj_address"]')?.classList.contains('selected')).toBe(true);
    expect(document.querySelector('[data-attr="att_line_1"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a quick-fix button posts its ops as one batch, with physicalize when the fix asks for it', () => {
    const { posted } = setup([attrError]);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate the tables' }));
    expect(posted).toEqual([{ type: 'ops', baseVersion: 7, ops: [], physicalize: true }]);
  });
});

// #313: the cause first, a button that fixes it, and the field it is about.
describe('a missing key', () => {
  const opened = (ops: unknown[], pick?: string) => {
    const r = applyOps(exampleModel('product'), ops as ModelOpBatch, modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const diagnostics = validateText('model', serialize(r.doc, modelKind), { gate: 'validate' });
    const posted: CanvasToHost[] = [];
    const state: StateMessage = { type: 'state', version: 1, doc: r.doc, diagnostics, registry: exampleRegistry, physicalStale: false };
    const view = render(<Canvas state={state} layer="logical" onLayerChange={() => {}} host={{ post: (m) => void posted.push(m) }} />);
    const drawer = view.container.querySelector<HTMLDetailsElement>('details.stc-problems')!;
    if (pick) fireEvent.click(within(drawer).getAllByRole('button', { name: new RegExp(pick) })[0]!);
    return { posted, diagnostics, drawer, doc: r.doc };
  };
  const unkeyed = [{ op: 'updateAttribute', id: 'att_account_number', unset: ['keyRole'] }];

  it('is one problem with the errors it causes folded under it, and folding them leaves the list open', () => {
    const { drawer, diagnostics } = opened(unkeyed);
    const errors = diagnostics.filter((x) => x.severity === 'error').length;
    expect(errors).toBeGreaterThan(2);
    expect(within(drawer).getByLabelText('1 error')).toBeTruthy();
    const more = drawer.querySelector<HTMLDetailsElement>('.stc-problem-follow-ons')!;
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')!.textContent).toBe(`${errors} errors caused by this`);
    expect(more.querySelectorAll('li')).toHaveLength(errors);
    more.open = false;
    fireEvent(more, new Event('toggle'));
    expect(drawer.open).toBe(true);
  });

  it('has a button that makes the attribute the key again, in one batch', () => {
    const { posted } = opened(unkeyed);
    fireEvent.click(screen.getByRole('button', { name: 'Make Account number the key of Account' }));
    expect(posted).toEqual([{ type: 'ops', baseVersion: 1, ops: [{ op: 'updateAttribute', id: 'att_account_number', set: { keyRole: 'primary' } }], physicalize: true }]);
  });

  it('lets the user choose when it is not clear, and choosing alone changes nothing', () => {
    const { posted, doc } = opened([
      { op: 'addObject', id: 'obj_region', name: 'Region', layers: ['logical'], attributes: [{ name: 'Code', logicalType: 'string' }, { name: 'Label', logicalType: 'string' }] },
      { op: 'addRelationship', id: 'rel_r', name: 'Region accounts', from: 'obj_region', to: 'obj_account', cardinality: '1:N' },
    ]);
    const label = doc.objects.find((o) => o.id === 'obj_region')!.attributes[1]!.id;
    const make = screen.getByRole<HTMLButtonElement>('button', { name: 'Make it the key' });
    expect(make.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Key of Region'), { target: { value: '1' } });
    expect(posted).toEqual([]);
    fireEvent.click(make);
    expect(posted).toMatchObject([{ ops: [{ op: 'updateAttribute', id: label, set: { keyRole: 'primary' } }], physicalize: true }]);
  });

  it('marks the Key line of the object, with the text beside it', () => {
    opened(unkeyed, 'Account has no key');
    const line = document.querySelector('.stc-panel .stc-field-invalid')!;
    expect(line.textContent).toContain('Key: ');
    expect(line.textContent).toContain('Error: Account has no key, so relationships cannot point to it.');
  });
});

it('marks the field an error is about, readable without colour (#313)', () => {
  setup([d('error', '/objects/0/attributes/1/logicalType', { message: 'Not a type.' }), d('warning', '/objects/0/attributes/1/name')]);
  fireEvent.click(screen.getByRole('button', { name: /Not a type/ }));
  const panel = screen.getByRole('dialog', { name: 'Properties' });
  const marked = [...panel.querySelectorAll('[aria-invalid="true"]')];
  expect(marked).toHaveLength(1); // the warning marks nothing
  expect(marked[0]!.closest('.stc-field')!.querySelector('label')!.textContent).toBe('Type');
  expect(marked[0]!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent).join(' ')).toContain('Error: Not a type.');
});

it.each([
  ['Key kind', '/objects/0/physicalization/params/surrogateKey/strategy'],
  ['Keep history', '/objects/0/physicalization/history'],
])('marks an error on %s under Key and history, with Advanced still closed (#313)', (label, path) => {
  setup([d('error', path, { message: 'Not allowed here.' })]);
  fireEvent.click(screen.getByRole('button', { name: /Not allowed here/ }));
  const panel = screen.getByRole('dialog', { name: 'Properties' });
  const marked = [...panel.querySelectorAll('[aria-invalid="true"]')];
  expect(marked).toEqual([screen.getByLabelText(label)]);
  expect(screen.getByRole('region', { name: 'Key and history' }).contains(marked[0]!)).toBe(true);
  expect(marked[0]!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent)).toContain('Error: Not allowed here.');
  expect(panel.querySelector<HTMLDetailsElement>('.stc-advanced')!.open).toBe(false);
});

it('marks a tick box too (#313)', () => {
  setup([d('error', '/objects/0/attributes/1/nullable', { message: 'Not allowed here.' })]);
  fireEvent.click(screen.getByRole('button', { name: /Not allowed here/ }));
  const box = screen.getByLabelText('Required');
  expect([box.getAttribute('type'), box.getAttribute('aria-invalid')]).toEqual(['checkbox', 'true']);
  expect(box.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent)).toContain('Error: Not allowed here.');
});

// #207: names, not ids, pointers or decision numbers.
describe('problem words', () => {
  const FIXTURES = join(import.meta.dirname, '../../core/test/fixtures/errors');
  const INTERNAL = /\/(objects|relationships|physical|vvls|settings)\b|\(D\d+\)|\((add|update|remove|assign)[A-Z]/;
  const ids = (doc: ModelDoc) => [...doc.objects.flatMap((o) => [o, ...o.attributes]), ...doc.relationships, ...doc.vvls, ...doc.physical.flatMap((t) => [t, ...t.columns])].map((x) => x.id);

  /** Fixtures often use an element's id as its name; give each a name that cannot be mistaken for one. */
  const renamed = (doc: ModelDoc): ModelDoc => {
    const m = structuredClone(doc);
    [...m.objects.flatMap((o) => [o, ...o.attributes]), ...m.relationships, ...m.vvls, ...m.physical.flatMap((t) => [t, ...t.columns])].forEach((x, i) => (x.name = `Name ${i}`));
    return m;
  };

  // Every core fixture that loads: whatever code comes later is covered by the fallback too.
  const cases = readdirSync(FIXTURES).flatMap((code) => {
    const files = readdirSync(join(FIXTURES, code));
    if (!files.includes('input.json') || files.includes('base.json')) return [];
    const input = readFileSync(join(FIXTURES, code, 'input.json'), 'utf8');
    const model = load(input, modelKind);
    if (!model.ok) return [];
    const applied = files.includes('ops.json') && applyOps(model.doc, JSON.parse(readFileSync(join(FIXTURES, code, 'ops.json'), 'utf8')), modelKind);
    const found = applied ? (applied.ok ? [] : applied.errors) : validateText('model', input, { gate: 'validate' });
    return found.length ? [{ code, model: renamed(model.doc), found }] : [];
  });

  it('covers most codes', () => expect(cases.length).toBeGreaterThan(20));

  it.each(cases)('$code: no id of the model, JSON pointer, op name or decision number', ({ model, found }) => {
    for (const x of found)
      for (const text of [problemText(model, x), problemHint(model, x) ?? '', where(model, x.path), ...(x.fixes ?? []).map((f) => fixTitle(model, f))]) {
        expect(text).not.toMatch(INTERNAL);
        for (const id of ids(model)) expect(text.split(/[^\w]+/)).not.toContain(id);
      }
  });

  const product = exampleModel('product');
  const edited = (change: (m: ModelDoc) => void): ModelDoc => {
    const m = structuredClone(product);
    change(m);
    return m;
  };
  const obj = (m: ModelDoc, id: string) => m.objects.find((o) => o.id === id)!;
  const noKeys = (m: ModelDoc, id: string) => obj(m, id).attributes.forEach((a) => delete a.keyRole);
  const refusal = (m: ModelDoc) => {
    const r = physicalizeText(JSON.stringify(m), {});
    return r.ok ? [] : r.errors.map((e) => problemText(m, e));
  };

  it('says which panel field to change when Physicalize is refused', () => {
    expect(refusal(edited((m) => (noKeys(m, 'obj_account'), delete obj(m, 'obj_account').physicalization)))).toContain(
      '"Account loans" points to Account, which has no key. On Account, set Key to Primary on an attribute, or set Surrogate key › Key kind.',
    );
    expect(
      refusal(edited((m) => (noKeys(m, 'obj_loan'), (obj(m, 'obj_loan').physicalization = { pattern: '1:1', history: 'scd2', params: { surrogateKey: { strategy: 'none' } } })))),
    ).toContain('Loan keeps history but has no key, so its versions cannot be told apart. Set Key to Primary on an attribute, or set Surrogate key › Key kind to Number or UUID.');
    const noSk = edited((m) => (obj(m, 'obj_loan').physicalization = { pattern: '1:1', history: 'scd2', params: { surrogateKey: { strategy: 'none' } } }));
    expect(physicalize(noSk).diagnostics.filter((x) => x.code === 'SCD2_NO_SURROGATE').map((x) => problemText(noSk, x))).toEqual([
      'Loan keeps history without a surrogate key, so its key repeats on every version. To give each version its own key, set Surrogate key › Key kind to Number, UUID or Hash.',
    ]);
  });

  it('keeps the remedy for a column name used twice, and names the field only for a name that breaks the standard', () => {
    const hints = (m: ModelDoc) => {
      const r = physicalizeText(JSON.stringify(m), {});
      return r.ok ? [] : r.errors.map((e) => problemHint(m, e));
    };
    const twice = edited((m) => obj(m, 'obj_loan').attributes.slice(0, 2).forEach((a) => (a.name = 'Same')));
    expect(hints(twice)).toEqual(['Rename one of the two logical elements, or pin a different physical name.']);
    const reserved = edited((m) => ((m.settings.namingStandard = { ...m.settings.namingStandard, reservedWords: ['principal'] }), delete obj(m, 'obj_loan').physicalization));
    expect(hints(reserved)).toEqual(['Rename the attribute, or set its column name in Loan › Physicalization › Column overrides.']);
  });

  it('says which table is out of date, and to fix errors first while Physicalize would refuse', () => {
    const drift = (m: ModelDoc) => validateText('model', JSON.stringify(m), { gate: 'validate' }).filter((x) => x.code === 'PHYSICAL_DRIFT').map((x) => problemText(m, x));
    const missing = edited((m) => (m.physical = m.physical.filter((t) => t.id !== 'tbl_loan')));
    expect(drift(missing)).toContain('There is no table for Loan yet. Run STC: Physicalize to regenerate the tables.');
    // A column whose whole table is missing names both, never its id.
    const column = { code: 'PHYSICAL_DRIFT', severity: 'error', path: '/physical/columns', objectId: 'col_loan__principal', message: '', fixes: [{}] } as unknown as Diagnostic;
    expect(problemText(missing, column)).toBe('There is no column principal yet, because Loan has no table. Run STC: Physicalize to regenerate the tables.');
    expect(drift(missing).join()).not.toMatch(/(col|tbl)_/);
    const old = edited((m) => (m.physical.find((t) => t.id === 'tbl_loan')!.name = 'old_loan'));
    expect(drift(old)).toEqual(['Table old_loan does not match the logical model. Run STC: Physicalize to regenerate the tables.']);
    const blocked = edited((m) => (noKeys(m, 'obj_account'), delete obj(m, 'obj_account').physicalization));
    expect(drift(blocked).every((t) => t.endsWith("Fix this model's errors first, then run STC: Physicalize."))).toBe(true);
  });

  it('leaves refs to other models and unknown ids readable as they are, so nothing is hidden', () => {
    const say = (message: string) => problemText(product, { code: 'FUTURE_CODE', severity: 'error', path: '', objectId: null, message } as unknown as Diagnostic);
    expect(say('obj_loan and customer:obj_loan and obj_nope at /objects/0/attributes/0 (D23).')).toBe(
      `Loan and customer:obj_loan and obj_nope at ${product.objects[0]!.name} › ${product.objects[0]!.attributes[0]!.name}.`,
    );
  });

  it('names the panel field of a reference that points at nothing', () => {
    const m = edited((x) => (x.relationships.find((r) => r.id === 'rel_account_loans')!.from = 'obj_gone'));
    expect(validateText('model', JSON.stringify(m), { gate: 'validate' }).map((e) => problemText(m, e))).toContain('"Account loans": the object in From does not exist. Pick another in From, or delete the relationship.');
  });
});
