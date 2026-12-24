import { readFileSync } from 'node:fs';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import {
  applyText,
  createRegistryView,
  load,
  mergeDocs,
  mergeText,
  modelKind,
  ontologyBaseKind,
  physicalizeText,
  registryKind,
  serialize,
  validateText,
  type MergeOptions,
} from '../src/index.js';

const models = new URL('../../../examples/retail-lending/models/', import.meta.url);
const reg = load(readFileSync(new URL('registry.json', models), 'utf8'), registryKind);
if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
const texts = new Map(reg.doc.models.map((m) => [m.id, readFileSync(new URL(m.path, models), 'utf8')]));
const docOf = (text: string): ModelDoc => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};
const registry = createRegistryView(reg.doc, new Map([...texts].map(([id, t]) => [id, docOf(t)])));

// Base: the example customer model plus a VVL and a diagram, so every collection kind is exercised.
const BASE = (() => {
  const customer = docOf(texts.get('customer')!);
  const withDiagram = serialize(
    { ...customer, diagrams: [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }, { ref: 'obj_address', x: 200, y: 0 }] }] },
    modelKind,
  );
  const vvl: ModelOp = { op: 'addVvl', id: 'vvl_status', name: 'Status', values: [{ code: 'PROSPECT' }, { code: 'ACTIVE', label: 'Active' }, { code: 'CLOSED' }] };
  const r = applyText('model', withDiagram, [vvl], { registry });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const p = physicalizeText(r.text, { registry });
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return p.text;
})();

const edit = (ops: object[]): string => {
  const r = applyText('model', BASE, ops, { registry });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.text;
};

/** Merges two op batches over BASE; asserts the result is valid, canonical and has a current physical layer. */
function merge(ours: object[], theirs: object[], opts: MergeOptions = {}) {
  const r = mergeText('model', BASE, edit(ours), edit(theirs), { ...opts, registry });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  expect(validateText('model', r.text, { gate: 'validate', registry })).toEqual([]);
  return { doc: docOf(r.text), text: r.text, conflicts: r.conflicts.map((c) => [c.path, c.objectId]), raw: r.conflicts };
}

const obj = (d: ModelDoc, id: string) => d.objects.find((o) => o.id === id);
const attrs = (d: ModelDoc, id: string) => obj(d, id)?.attributes.map((a) => a.id);
const codes = (d: ModelDoc) => d.vvls.find((v) => v.id === 'vvl_status')!.values.map((v) => v.code);
const nodes = (d: ModelDoc) => d.diagrams[0]!.nodes.map((n) => [n.ref, n.x, n.y]);
const addObj = (name: string, extra: object = {}) => ({ op: 'addObject', name, layers: ['logical'], attributes: [{ name: `${name} code`, logicalType: 'string', fields: { keyRole: 'primary' } }], ...extra });
const addAtt = (objectId: string, name: string) => ({ op: 'addAttribute', objectId, name, logicalType: 'string' });
const rename = (id: string, name: string) => ({ op: 'updateObject', id, set: { name } });
const layout = (y: number, ay = 0) => ({ op: 'setLayout', diagramId: 'dgm_main', nodes: [{ ref: 'obj_customer', x: 0, y }, { ref: 'obj_address', x: 200, y: ay }] });

describe('mergeDocs / mergeText matrix', () => {
  it('1. no change on either side returns base byte-identically', () => {
    expect(merge([], []).text).toBe(BASE);
  });

  it('2. a change on ours only is kept', () => {
    const m = merge([addObj('Loan')], []);
    expect(obj(m.doc, 'obj_loan')).toBeDefined();
    expect(m.conflicts).toEqual([]);
  });

  it('object tags (D66) merge like any field: one-sided edits apply, different edits conflict', () => {
    const tag = (tags: string[]) => ({ op: 'updateObject', id: 'obj_customer', set: { tags } });
    const m = merge([tag(['core'])], [rename('obj_customer', 'Client')]);
    expect([obj(m.doc, 'obj_customer')?.tags, obj(m.doc, 'obj_customer')?.name, m.conflicts]).toEqual([['core'], 'Client', []]);
    const c = merge([tag(['core'])], [tag(['party'])]);
    expect(c.conflicts).toEqual([[expect.stringMatching(/^\/objects\/\d+\/tags$/), 'obj_customer']]);
    expect(obj(c.doc, 'obj_customer')?.tags).toEqual(['core']);
  });

  it('3. a change on theirs only is taken', () => {
    const m = merge([], [addObj('Loan')]);
    expect(obj(m.doc, 'obj_loan')).toBeDefined();
    expect(m.conflicts).toEqual([]);
  });

  it('4. parallel adds of different objects keep both, and both get physical tables', () => {
    const m = merge([addObj('Loan')], [addObj('Branch')]);
    expect(m.doc.objects.map((o) => o.id)).toEqual(['obj_address', 'obj_branch', 'obj_customer', 'obj_loan']);
    expect(m.doc.physical.map((t) => t.id)).toEqual(expect.arrayContaining(['tbl_branch', 'tbl_loan']));
    expect(m.conflicts).toEqual([]);
  });

  it('5. the identical add on both sides is taken once', () => {
    const m = merge([addObj('Loan')], [addObj('Loan')]);
    expect(m.doc.objects.filter((o) => o.id === 'obj_loan')).toHaveLength(1);
    expect(m.conflicts).toEqual([]);
  });

  it('6. the same id added with different content is a conflict; ours wins', () => {
    const m = merge([addObj('Loan', { id: 'obj_loan' })], [addObj('Loan account', { id: 'obj_loan' })]);
    expect(m.conflicts).toEqual([['/objects/2/name', 'obj_loan']]);
    expect(obj(m.doc, 'obj_loan')?.name).toBe('Loan');
  });

  it('7. parallel attribute adds to one object keep both, ours first', () => {
    const m = merge([addAtt('obj_customer', 'Phone')], [addAtt('obj_customer', 'Nickname')]);
    expect(attrs(m.doc, 'obj_customer')?.slice(-2)).toEqual(['att_phone', 'att_nickname']);
    expect(m.conflicts).toEqual([]);
  });

  it('8. rename on one side and a description edit on the other both apply', () => {
    const m = merge([rename('obj_customer', 'Client')], [{ op: 'updateObject', id: 'obj_customer', set: { description: 'Edited.' } }]);
    expect(obj(m.doc, 'obj_customer')).toMatchObject({ name: 'Client', description: 'Edited.' });
    expect(m.conflicts).toEqual([]);
  });

  it('9. different renames of one object conflict; ours wins and the report holds all three values', () => {
    const m = merge([rename('obj_customer', 'Client')], [rename('obj_customer', 'Party')]);
    expect(m.conflicts).toEqual([['/objects/1/name', 'obj_customer']]);
    expect(m.raw[0]).toMatchObject({ code: 'MERGE_CONFLICT', base: 'Customer', ours: 'Client', theirs: 'Party' });
    expect(obj(m.doc, 'obj_customer')?.name).toBe('Client');
  });

  it('10. the same rename on both sides is not a conflict', () => {
    expect(merge([rename('obj_customer', 'Client')], [rename('obj_customer', 'Client')]).conflicts).toEqual([]);
  });

  it('11. ours removes an attribute theirs edited: delete-vs-modify conflict, removed', () => {
    const m = merge([{ op: 'removeAttribute', id: 'att_email' }], [{ op: 'updateAttribute', id: 'att_email', set: { length: 320 } }]);
    expect(m.conflicts).toEqual([['/objects/1/attributes/3', 'att_email']]);
    expect(attrs(m.doc, 'obj_customer')).not.toContain('att_email');
  });

  it('12. ours edits an attribute theirs removed: conflict, ours edit kept', () => {
    const m = merge([{ op: 'updateAttribute', id: 'att_email', set: { length: 320 } }], [{ op: 'removeAttribute', id: 'att_email' }]);
    expect(m.conflicts).toEqual([['/objects/1/attributes/3', 'att_email']]);
    expect(obj(m.doc, 'obj_customer')?.attributes.find((a) => a.id === 'att_email')).toMatchObject({ length: 320 });
  });

  it('13. a removal against no change is taken', () => {
    const m = merge([], [{ op: 'removeAttribute', id: 'att_email' }]);
    expect(attrs(m.doc, 'obj_customer')).not.toContain('att_email');
    expect(m.conflicts).toEqual([]);
  });

  it('14. parallel VVL value adds keep both', () => {
    const m = merge([{ op: 'addVvlValue', vvlId: 'vvl_status', code: 'DORMANT' }], [{ op: 'addVvlValue', vvlId: 'vvl_status', code: 'FROZEN', index: 0 }]);
    expect(codes(m.doc)).toEqual(['FROZEN', 'PROSPECT', 'ACTIVE', 'CLOSED', 'DORMANT']);
    expect(m.conflicts).toEqual([]);
  });

  it('15. different labels for one VVL value conflict', () => {
    const set = (label: string) => ({ op: 'updateVvlValue', vvlId: 'vvl_status', code: 'ACTIVE', set: { label } });
    const m = merge([set('Live')], [set('Open')]);
    expect(m.conflicts).toEqual([['/vvls/0/values/1/label', 'vvl_status']]);
  });

  it('16. a VVL value move on one side and an add on the other both apply (author order, D50)', () => {
    const m = merge([{ op: 'moveVvlValue', vvlId: 'vvl_status', code: 'CLOSED', index: 0 }], [{ op: 'addVvlValue', vvlId: 'vvl_status', code: 'DORMANT' }]);
    expect(codes(m.doc)).toEqual(['CLOSED', 'PROSPECT', 'ACTIVE', 'DORMANT']);
    expect(m.conflicts).toEqual([]);
  });

  it('17. different reorders of VVL values conflict; ours order kept', () => {
    const m = merge([{ op: 'moveVvlValue', vvlId: 'vvl_status', code: 'CLOSED', index: 0 }], [{ op: 'moveVvlValue', vvlId: 'vvl_status', code: 'PROSPECT', index: 2 }]);
    expect(m.conflicts).toEqual([['/vvls/0/values', 'vvl_status']]);
    expect(codes(m.doc)).toEqual(['CLOSED', 'PROSPECT', 'ACTIVE']);
  });

  it('18. deprecating one value and relabelling another both apply', () => {
    const m = merge(
      [{ op: 'deprecateVvlValue', vvlId: 'vvl_status', code: 'PROSPECT', effectiveTo: '2026-12-31' }],
      [{ op: 'updateVvlValue', vvlId: 'vvl_status', code: 'CLOSED', set: { label: 'Closed' } }],
    );
    expect(m.doc.vvls[0]!.values).toEqual([
      { code: 'PROSPECT', effectiveTo: '2026-12-31', status: 'deprecated' },
      { code: 'ACTIVE', label: 'Active' },
      { code: 'CLOSED', label: 'Closed' },
    ]);
    expect(m.conflicts).toEqual([]);
  });

  it('19. layout vs layout on the same node resolves to ours by default, never reported', () => {
    const m = merge([layout(40)], [layout(80)]);
    expect(nodes(m.doc)).toEqual([['obj_address', 200, 0], ['obj_customer', 0, 40]]);
    expect(m.conflicts).toEqual([]);
  });

  it('20. --layout theirs takes theirs', () => {
    expect(nodes(merge([layout(40)], [layout(80)], { layout: 'theirs' }).doc)).toEqual([['obj_address', 200, 0], ['obj_customer', 0, 80]]);
  });

  it('21. layout moves of different nodes both apply', () => {
    expect(nodes(merge([layout(40)], [layout(0, 60)]).doc)).toEqual([['obj_address', 200, 60], ['obj_customer', 0, 40]]);
  });

  it('22. the physical section is regenerated, not merged: parallel attribute adds give both columns', () => {
    const m = merge([addAtt('obj_address', 'Region')], [addAtt('obj_address', 'Unit')]);
    const cols = m.doc.physical.find((t) => t.id === 'tbl_address')!.columns.map((c) => c.id);
    expect(cols).toEqual(expect.arrayContaining(['col_address__region', 'col_address__unit']));
    expect(m.conflicts).toEqual([]);
  });

  it('23. an attribute moved by ours and edited by theirs lands moved with the edit', () => {
    const m = merge([{ op: 'moveAttribute', id: 'att_email', toObjectId: 'obj_address', index: 0 }], [{ op: 'updateObject', id: 'obj_address', set: { description: 'Edited.' } }]);
    expect(attrs(m.doc, 'obj_address')?.[0]).toBe('att_email');
    expect(obj(m.doc, 'obj_address')?.description).toBe('Edited.');
    expect(m.conflicts).toEqual([]);
  });

  it('24. a merge that breaks a rule fails instead of returning an invalid file', () => {
    const ours = edit([{ ...layout(0), nodes: [{ ref: 'obj_customer', x: 0, y: 0 }] },{ op: 'removeRelationship', id: 'rel_customer_address' }, { op: 'removeObject', id: 'obj_address' }]);
    const theirs = edit([{ op: 'addRelationship', name: 'billed at', from: 'obj_customer', to: 'obj_address', cardinality: '1:N' }]);
    const r = mergeText('model', BASE, ours, theirs, { registry });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.map((e) => e.code)).toContain('REL_ENDPOINT_MISSING');
  });

  it('25. with no common ancestor, equal sides merge cleanly and differences conflict', () => {
    expect(mergeText('model', '', BASE, BASE, { registry })).toMatchObject({ ok: true, text: BASE, conflicts: [] });
    const r = mergeText('model', '', edit([rename('obj_customer', 'Client')]), BASE, { registry });
    expect(r.ok && r.conflicts.map((c) => c.path)).toEqual(['/objects/1/name']);
  });

  it('26. without a registry, a model with link tables is refused (REF_CROSS_UNCHECKED)', () => {
    const r = mergeText('model', BASE, BASE, edit([addObj('Loan')]));
    expect(!r.ok && r.errors.map((e) => e.code)).toEqual(['REF_CROSS_UNCHECKED']);
  });

  it('27. warns (stale) when the merge leaves another model physical layer stale (D44)', () => {
    const product = texts.get('product')!;
    const theirs = applyText('model', product, [{ op: 'updateAttribute', id: 'att_account_number', set: { logicalType: 'integer' }, unset: ['length'] }], { registry });
    if (!theirs.ok) throw new Error(JSON.stringify(theirs.errors));
    const r = mergeText('model', product, product, theirs.text, { registry });
    expect(r).toMatchObject({ ok: true, conflicts: [], stale: ['customer'] });
    expect(mergeText('model', product, product, product, { registry })).toMatchObject({ ok: true, stale: [] });
  });

  it('28. ontology files merge by the same engine', () => {
    const text = serialize({ $schema: 'https://schemas.stc.invalid/ontology.schema.v1.json', formatVersion: '1.0' }, ontologyBaseKind);
    expect(mergeText('ontology', text, text, text)).toEqual({ ok: true, text, conflicts: [], stale: [] });
  });

  it('a table name pin (D71) on one side and an object rename on the other: the table keeps its id and the pinned name', () => {
    const m = merge([{ op: 'setPhysicalization', target: 'obj_address', physicalization: { pattern: '1:1', params: { tableName: 'postal_address' } } }], [rename('obj_address', 'Location')]);
    expect(m.doc.physical.find((t) => t.id === 'tbl_address')?.name).toBe('postal_address');
    expect(obj(m.doc, 'obj_address')?.name).toBe('Location');
    expect(m.conflicts).toEqual([]);
  });

  it('is deterministic and symmetric for non-conflicting changes', () => {
    const [a, b] = [[addObj('Loan'), rename('obj_customer', 'Client')], [addAtt('obj_address', 'Region'), { op: 'addVvlValue', vvlId: 'vvl_status', code: 'DORMANT' }]];
    expect(merge(a, b).text).toBe(merge(b, a).text);
  });

  it('a multi-conflict report matches the golden', () => {
    const ours = [rename('obj_customer', 'Client'), { op: 'removeAttribute', id: 'att_email' }];
    const theirs = [rename('obj_customer', 'Party'), { op: 'updateAttribute', id: 'att_email', set: { length: 320 } }];
    expectGolden(import.meta.url, 'merge.conflicts.json', JSON.stringify(merge(ours, theirs).raw, null, 2) + '\n');
  });

  it('mergeDocs keeps "__proto__" as data', () => {
    const kind = { ...ontologyBaseKind, collections: [] } as typeof ontologyBaseKind;
    const m = mergeDocs(kind, {} as never, JSON.parse('{"__proto__": {"a": 1}}') as never, {} as never);
    expect(Object.getPrototypeOf(m.doc)).toBe(Object.prototype);
    expect(Object.hasOwn(m.doc as object, '__proto__')).toBe(true);
  });
});
