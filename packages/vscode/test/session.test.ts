import { applyText, attachRanges, CODES, modelKind, physicalizeText, serialize } from '@stc/core';
import type { RejectedMessage, StateMessage } from '@stc/canvas';
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelDoc } from '@stc/schema';
import { workspaceRegistry } from '../src/registry.js';
import { batchEdit, buildState, errorText, ghostsFor, importedVvlsFor, minimalEdit, Session } from '../src/session.js';
import { exampleText, FakeDoc, MODELS, session } from './fake.js';

const REFERENCE = 'reference/reference.model.json';
const addLoan = [
  { op: 'addObject', name: 'Loan', layers: ['logical'] },
  { op: 'addAttribute', objectId: 'obj_loan', name: 'Loan Number', logicalType: 'string' },
];

describe('canvas protocol (host side)', () => {
  it('answers ready with state for the current version', async () => {
    const { posted, s } = session(exampleText(REFERENCE));
    await s.receive({ type: 'ready' });
    const state = posted[0] as StateMessage;
    expect(state).toMatchObject({ type: 'state', version: 1, physicalStale: false });
    expect(state.doc?.model.id).toBe('reference');
    expect(state.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('applies one batch as one edit (one undo step), saves it, and matches stc apply byte for byte', async () => {
    const text = exampleText(REFERENCE);
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    const applied = applyText('model', text, addLoan);
    const expected = applied.ok && physicalizeText(applied.text); // the editor re-physicalizes (D63)
    expect(expected && expected.ok && doc.text === expected.text).toBe(true);
    expect([doc.edits, doc.saves, doc.undoStack.length]).toEqual([1, 1, 1]);
    expect(posted).toHaveLength(1);
    expect((posted[0] as StateMessage).version).toBe(2);
    expect((posted[0] as StateMessage).doc?.objects.map((o) => o.id)).toContain('obj_loan');
    doc.undo();
    expect(doc.text).toBe(text);
  });

  it('rejects a stale baseVersion without editing, then sends fresh state', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    doc.set(doc.text); // someone else edited: version 2
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    expect(doc.edits).toBe(0);
    expect(posted.map((m) => m.type)).toEqual(['rejected', 'state']);
    expect(posted[0]).toEqual({ type: 'rejected', baseVersion: 1, diagnostics: [] });
    expect((posted[1] as StateMessage).version).toBe(2);
  });

  it('runs batches in order, so a second batch on the same base version is stale', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    const first = s.receive({ type: 'ops', baseVersion: 1, ops: addLoan.slice(0, 1) as never });
    const second = s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addObject', name: 'Fee', layers: ['logical'] }] as never });
    await Promise.all([first, second]);
    expect(doc.edits).toBe(1);
    expect(posted.map((m) => m.type)).toEqual(['state', 'rejected', 'state']);
  });

  it("refuses a 'required' batch whose generated name is already used, leaving the text untouched (#212)", async () => {
    const model = JSON.parse(exampleText('product/product.model.json')) as ModelDoc;
    model.objects.find((o) => o.id === 'obj_loan')!.physicalization = { pattern: '1:1', params: { tableName: 'LN_MST' } };
    const text = serialize(model, modelKind);
    const ops = [
      { op: 'updateObject', id: 'obj_loan', set: { name: 'Account' } },
      { op: 'setPhysicalization', target: 'obj_loan', physicalization: { pattern: '1:1' } },
    ];
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: ops as never, physicalize: 'required' });
    expect([doc.text, doc.edits]).toEqual([text, 0]);
    expect((posted[0] as RejectedMessage).diagnostics.map((d) => d.code)).toEqual(['NAMING_VIOLATION']);
  });

  it('rejects a batch core refuses, leaving the text untouched', async () => {
    const text = exampleText(REFERENCE);
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addAttribute', objectId: 'obj_missing', name: 'X', logicalType: 'string' }] as never });
    expect(doc.text).toBe(text);
    expect(doc.edits).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.type).toBe('rejected');
    expect((posted[0] as RejectedMessage).diagnostics.length).toBeGreaterThan(0);
  });

  it('skips its own echo but re-posts on external changes', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    await s.refresh();
    expect(posted).toHaveLength(1);
    doc.undo(); // VS Code undo, or a checkout: the text changes underneath the canvas
    await s.refresh();
    expect(posted).toHaveLength(2);
    expect((posted[1] as StateMessage).doc?.objects.map((o) => o.id)).not.toContain('obj_loan');
  });
});

describe('auto-physicalize (D63)', () => {
  const CUSTOMER = 'customer/customer.model.json';
  const removeRel = [{ op: 'removeRelationship', id: 'rel_customer_address' }];
  const addRel = [
    { op: 'addRelationship', name: 'Customer address', from: 'obj_customer', to: 'obj_address', cardinality: 'M:N' },
    { op: 'setPhysicalization', target: 'rel_customer_address', physicalization: { pattern: 'bridge' } },
  ];
  async function registered(text: string) {
    const reg = await workspaceRegistry(join(MODELS, 'customer'), (p) => readFile(p, 'utf8').catch(() => undefined));
    const doc = new FakeDoc(text);
    const posted: (StateMessage | RejectedMessage)[] = [];
    const s = new Session(doc, (m) => posted.push(m as StateMessage), async () => reg!.view);
    return { doc, posted, s };
  }
  const drift = (m: StateMessage) => m.physicalStale || m.diagnostics.some((d) => d.code === 'PHYSICAL_DRIFT');

  it('deleting and re-creating a relationship leaves no drift, each batch one undo step', async () => {
    const text = exampleText(CUSTOMER);
    const { doc, posted, s } = await registered(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: removeRel as never });
    expect(doc.text).not.toContain('rel_customer_address');
    const removed = doc.text;
    await s.receive({ type: 'ops', baseVersion: 2, ops: addRel as never });
    expect(posted.map((m) => m.type)).toEqual(['state', 'state']);
    expect(posted.map((m) => drift(m as StateMessage))).toEqual([false, false]);
    expect(doc.text).toBe(text);
    expect(doc.edits).toBe(2);
    doc.undo();
    expect(doc.text).toBe(removed);
    doc.undo();
    expect(doc.text).toBe(text);
  });

  it('leaves physical alone for diagram-only batches', async () => {
    const stale = applyText('model', exampleText(CUSTOMER), removeRel);
    if (!stale.ok) throw new Error('setup');
    const { doc, posted, s } = await registered(stale.text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addDiagram', name: 'Main' }] as never });
    expect(doc.text).toContain('dgm_main');
    const physical = (t: string) => (JSON.parse(t) as ModelDoc).physical;
    expect(physical(doc.text)).toEqual(physical(stale.text));
    expect(drift(posted[0] as StateMessage)).toBe(true);
  });
});

describe('quick fixes and hints (#89)', () => {
  const CUSTOMER = 'customer/customer.model.json';
  const registry = async () => (await workspaceRegistry(join(MODELS, 'customer'), (p) => readFile(p, 'utf8').catch(() => undefined)))!.view;
  /** The customer example with an attribute renamed but physical not regenerated, so physical drifts. */
  function drifted(): string {
    const doc = JSON.parse(exampleText(CUSTOMER)) as ModelDoc;
    doc.objects[0]!.attributes[1]!.name = 'Renamed Thing';
    return serialize(doc, modelKind);
  }

  it('every diagnostic in state has a hint, the code\'s generic fix when core has no specific one', async () => {
    const reg = await registry();
    const state = buildState(drifted(), 1, reg);
    expect(state.diagnostics.length).toBeGreaterThan(0);
    for (const d of state.diagnostics) expect(d.hint).toBeTruthy();
    const plain = buildState(exampleText(CUSTOMER), 1).diagnostics.find((d) => d.code === 'REF_CROSS_UNCHECKED');
    expect(plain?.hint).toBeTruthy();
  });

  it('a diagnostic\'s fix, posted as one batch, clears it in one edit and one undo step', async () => {
    const text = drifted();
    const reg = await registry();
    const d = buildState(text, 1, reg).diagnostics.find((x) => x.code === 'PHYSICAL_DRIFT');
    const fix = d!.fixes![0]!;
    expect(fix).toMatchObject({ ops: [], physicalize: true });
    const doc = new FakeDoc(text);
    const posted: StateMessage[] = [];
    const s = new Session(doc, (m) => posted.push(m as StateMessage), async () => reg);
    await s.receive({ type: 'ops', baseVersion: 1, ops: fix.ops as never, physicalize: true });
    expect([doc.edits, doc.saves, doc.undoStack.length]).toEqual([1, 1, 1]);
    expect(posted.at(-1)!.diagnostics.filter((x) => x.code === 'PHYSICAL_DRIFT')).toEqual([]);
    doc.undo();
    expect(doc.text).toBe(text);
  });

  it('batchEdit: no edit when nothing changes; core errors come back unapplied', async () => {
    const text = exampleText(CUSTOMER);
    expect(batchEdit(text, [], await registry(), true)).toEqual({ ok: true, edit: null });
    const bad = batchEdit(text, [{ op: 'removeObject', id: 'obj_nope' }]);
    expect(bad.ok).toBe(false);
  });

  it('settings.diagnostics off silences a warning in state (canvas and Problems)', () => {
    const doc = JSON.parse(exampleText(CUSTOMER)) as ModelDoc;
    expect(buildState(serialize(doc, modelKind), 1).diagnostics.some((d) => d.code === 'REF_CROSS_UNCHECKED')).toBe(true);
    doc.settings.diagnostics = { REF_CROSS_UNCHECKED: 'off' };
    expect(buildState(serialize(doc, modelKind), 1).diagnostics.some((d) => d.code === 'REF_CROSS_UNCHECKED')).toBe(false);
    expect(CODES.REF_CROSS_UNCHECKED.severity).toBe('warning');
  });
});

describe('errorText', () => {
  it('names elements in notifications, and keeps the message of a model that does not load (#207)', () => {
    const doc = JSON.parse(exampleText('product/product.model.json')) as ModelDoc;
    const err = { code: 'PHYS_PARAM_INVALID', severity: 'error', path: '/objects/0/physicalization/params/columns/0', objectId: doc.objects[0]!.id, message: `${doc.objects[0]!.id} is wrong.` } as const;
    expect(errorText(JSON.stringify(doc), [err])).toBe(`${doc.objects[0]!.name} is wrong.`);
    expect(errorText('{', [err])).toBe(err.message);
  });
});

describe('ghosts and views', () => {
  it('fills ghosts for imported objects the diagrams place, from the registry', async () => {
    const reg = await workspaceRegistry(join(MODELS, 'customer'), (p) => readFile(p, 'utf8').catch(() => undefined));
    const doc = JSON.parse(exampleText('customer/customer.model.json')) as ModelDoc;
    doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }, { ref: 'product:obj_account', x: 400, y: 0 }, { ref: 'product:obj_nope', x: 800, y: 0 }] }];
    const ghosts = ghostsFor(doc, reg!.view);
    const i = reg!.view.model('product')!.objects.findIndex((o) => o.id === 'obj_account');
    expect(ghosts).toEqual([{ ref: 'product:obj_account', object: reg!.view.model('product')!.objects[i], path: `/objects/${i}` }]);
    expect(buildState(JSON.stringify(doc), 1, reg!.view).ghosts).toEqual(ghosts);
    // It places none, but the landscape names the objects registry links join (#207).
    expect(buildState(exampleText(REFERENCE), 1, reg!.view).ghosts?.map((g) => g.object.name)).toEqual(['Customer', 'Account']);
  });

  it('resolves imported VVLs through the registry (customer imports reference:vvl_country); a missing one is left out', async () => {
    const reg = await workspaceRegistry(join(MODELS, 'customer'), (p) => readFile(p, 'utf8').catch(() => undefined));
    const text = exampleText('customer/customer.model.json');
    const ref = reg!.view.model('reference')!;
    const i = ref.vvls.findIndex((v) => v.id === 'vvl_country');
    const country = { ref: 'reference:vvl_country', modelName: 'Reference', vvl: ref.vvls[i], path: `/vvls/${i}` };
    expect(buildState(text, 1, reg!.view).importedVvls).toEqual([country]);
    expect(country.vvl).toMatchObject({ name: 'Country', description: expect.any(String), values: expect.arrayContaining([{ code: 'GB', label: 'United Kingdom' }]) });
    const doc = JSON.parse(text) as ModelDoc;
    doc.imports = [{ model: 'reference', vvls: ['vvl_nope', 'vvl_country'] }, { model: 'nowhere', vvls: ['vvl_x'] }];
    expect(importedVvlsFor(doc, reg!.view)).toEqual([country]);
    expect(buildState(text, 1).importedVvls).toBeUndefined();
  });

  it('sends where other models use this one\'s lists, and posts again only when another model changes that (#235)', async () => {
    let product = exampleText('product/product.model.json');
    let reads = 0;
    const read = (p: string) => (reads++, p.endsWith('product.model.json') ? Promise.resolve(product) : readFile(p, 'utf8').catch(() => undefined));
    const posted: StateMessage[] = [];
    const s = new Session(new FakeDoc(exampleText(REFERENCE)), (m) => m.type === 'state' && posted.push(m), async () => (await workspaceRegistry(join(MODELS, 'reference'), read))?.view);
    await s.refreshUses(); // the canvas is not listening yet
    expect([reads, posted.length]).toEqual([0, 0]);
    await s.receive({ type: 'ready' });
    const uses = () => posted.at(-1)!.vvlUsesElsewhere?.map((u) => `${u.vvlId}: ${u.modelName} ${u.objectName} ${u.attributeName}`);
    expect(uses()).toEqual(['vvl_country: Customer Address Country', 'vvl_currency: Product Account Currency', 'vvl_product_type: Product Loan Product type']);
    product = product.replace('"name": "Product"', '"name": "Product"  ');
    await s.refreshUses();
    expect(posted).toHaveLength(1);
    const r = applyText('model', product, [{ op: 'updateAttribute', id: 'att_currency', set: { name: 'Money' } }]);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    product = r.text;
    await s.refreshUses();
    expect(posted).toHaveLength(2);
    expect(uses()).toContain('vvl_currency: Product Account Money');
  });

  it('renames every row as one edit and one undo step, with the tables, and answers before the fresh state (#311)', async () => {
    const text = exampleText('product/product.model.json');
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'renameAll', baseVersion: 1, rows: [{ line: 1, old: 'obj_loan', name: 'Loan agreement' }, { line: 2, old: 'att_principal', name: 'Amount borrowed' }] });
    expect(posted.map((m) => m.type)).toEqual(['renamed', 'state']);
    expect(posted[0]).toEqual({ type: 'renamed', errors: [] });
    const table = (posted[1] as StateMessage).doc!.physical.find((t) => t.name === 'loan_agreement')!;
    expect(table.columns.map((c) => c.name)).toContain('amount_borrowed');
    expect([doc.edits, doc.undoStack.length]).toEqual([1, 1]);
    doc.undo();
    expect(doc.text).toBe(text);
  });

  it('answers a clash by row and a stale version without one, and changes nothing (#311)', async () => {
    const { doc, posted, s } = session(exampleText('product/product.model.json'));
    await s.receive({ type: 'renameAll', baseVersion: 1, rows: [{ line: 1, old: 'att_principal', name: 'Amount borrowed' }, { line: 2, old: 'obj_loan', name: 'Account' }] });
    expect(posted).toEqual([{ type: 'renamed', errors: [{ line: 2, message: 'Physical table name "account" is used twice.' }] }]);
    expect(doc.edits).toBe(0);
    doc.set(doc.text); // someone else edited
    posted.length = 0;
    await s.receive({ type: 'renameAll', baseVersion: 1, rows: [{ line: 1, old: 'obj_loan', name: 'Loan agreement' }] });
    expect(posted.map((m) => m.type)).toEqual(['renamed', 'state']);
    expect(posted[0]).toEqual({ type: 'renamed', errors: [{ message: expect.stringContaining('Try again') }] });
    expect(doc.edits).toBe(0);
  });

  it('holds a landscape request until the canvas has had its first state', async () => {
    const { posted, s } = session(exampleText(REFERENCE));
    s.show('landscape');
    expect(posted).toEqual([]);
    await s.receive({ type: 'ready' });
    expect(posted.map((m) => m.type)).toEqual(['state', 'show']);
    s.show('landscape');
    expect(posted.map((m) => m.type)).toEqual(['state', 'show', 'show']);
  });
});

// The extension maps state diagnostics to Problems ranges with attachRanges (src/extension.ts).
const problems = (text: string) => attachRanges(text, buildState(text, 1).diagnostics);

describe('diagnostic ranges', () => {
  it('puts invalid JSON on its line and disables editing (doc null)', () => {
    const text = '{\n  "a": 1,\n  oops\n}\n';
    expect(buildState(text, 3).doc).toBeNull();
    expect(problems(text)[0]!.range?.start.line).toBe(2);
  });

  it('puts a rule error on the line of the offending value', () => {
    const text = exampleText(REFERENCE).replace('"code": "GB"', '"code": "DE"');
    const dup = problems(text).find((d) => d.severity === 'error');
    expect(dup).toBeDefined();
    const lines = text.split('\n');
    const line = dup!.range!.start.line;
    expect(lines[line]).toContain('"code": "DE"');
    expect(lines.findIndex((l) => l.includes('"code": "DE"'))).toBeLessThan(line);
  });
});

describe('minimalEdit', () => {
  it.each([
    ['abc', 'abc'],
    ['abc', 'abXc'],
    ['abc', ''],
    ['', 'xyz'],
    ['aaaa', 'aa'],
    ['{"a":1}\n', '{"a":1,"b":2}\n'],
  ])('%j -> %j', (a, b) => {
    const e = minimalEdit(a, b);
    expect(a.slice(0, e.start) + e.text + a.slice(e.end)).toBe(b);
    expect(e.end).toBeGreaterThanOrEqual(e.start);
  });
});
