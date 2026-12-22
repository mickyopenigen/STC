import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ModelDoc, ModelOp, RegistryDoc, RegistryOp } from '@stc/schema';
import { applyOps, applyText, load, modelKind, registryKind, serialize, type DocumentKind } from '../src/index.js';

function canonical<D>(file: string, kind: DocumentKind<D, never>): { doc: D; text: string } {
  const r = load(readFileSync(new URL(`./fixtures/docs/${file}`, import.meta.url), 'utf8'), kind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const text = serialize(r.doc, kind);
  const again = load(text, kind);
  if (!again.ok) throw new Error('canonical text does not load');
  return { doc: again.doc, text };
}
const model = canonical<ModelDoc>('model.json', modelKind);
const registry = canonical<RegistryDoc>('registry.json', registryKind);
const mtext = (d: ModelDoc) => serialize(d, modelKind);

/** [name, setup batch, op, the op with a physical target (null: the op names no model element)]. */
type Case<O> = [string, O[], O, O | null];
const modelCases: Case<ModelOp>[] = [
  ['addObject', [], { op: 'addObject', name: 'Loan', layers: ['logical'], fields: { grain: 'One row per loan.' } }, { op: 'addObject', id: 'tbl_loan', name: 'Loan', layers: ['logical'] }],
  ['addObject (inline, D72)', [], { op: 'addObject', name: 'Loan', layers: ['logical'], attributes: [{ name: 'Status', logicalType: 'string' }, { id: 'att_amount', name: 'Amount', logicalType: 'decimal', fields: { precision: 18, scale: 2 } }], physicalization: { pattern: '1:1' } }, null],
  ['updateObject', [], { op: 'updateObject', id: 'obj_customer', set: { name: 'Client', description: 'A person.' }, unset: ['grain'] }, { op: 'updateObject', id: 'tbl_customer', set: { name: 'x' } }],
  ['removeObject', [{ op: 'removeRelationship', id: 'rel_customer_address' }, { op: 'setPhysicalization', target: 'obj_address', physicalization: { pattern: '1:1' } }], { op: 'removeObject', id: 'obj_address' }, { op: 'removeObject', id: 'tbl_address' }],
  ['addAttribute', [], { op: 'addAttribute', objectId: 'obj_customer', index: 1, name: 'Email', logicalType: 'string', fields: { length: 200 } }, { op: 'addAttribute', objectId: 'tbl_customer', name: 'Email', logicalType: 'string' }],
  ['updateAttribute', [], { op: 'updateAttribute', id: 'att_credit_limit', set: { precision: 20, nullable: false }, unset: ['min'] }, { op: 'updateAttribute', id: 'col_customer__credit_limit', set: { nullable: false } }],
  ['removeAttribute', [], { op: 'removeAttribute', id: 'att_birth_date' }, { op: 'removeAttribute', id: 'col_customer__birth_date' }],
  ['moveAttribute', [], { op: 'moveAttribute', id: 'att_birth_date', toObjectId: 'obj_address', index: 1 }, { op: 'moveAttribute', id: 'att_birth_date', toObjectId: 'tbl_address', index: 0 }],
  ['addRelationship', [], { op: 'addRelationship', name: 'billed at', from: 'obj_customer', to: 'obj_address', cardinality: '1:N' }, { op: 'addRelationship', name: 'x', from: 'tbl_customer', to: 'obj_address', cardinality: '1:N' }],
  ['updateRelationship', [], { op: 'updateRelationship', id: 'rel_customer_address', set: { description: 'Home.', name: 'resides at' } }, { op: 'updateRelationship', id: 'rel_customer_address', set: { to: 'tbl_address' } }],
  ['removeRelationship', [], { op: 'removeRelationship', id: 'rel_customer_address' }, { op: 'removeRelationship', id: 'tbl_customer_address' }],
  ['addVvl', [], { op: 'addVvl', name: 'Segment', description: 'Marketing segment.', values: [{ code: 'A' }, { code: 'B', weight: 2 }] }, { op: 'addVvl', id: 'tbl_segment', name: 'Segment' }],
  ['updateVvl', [], { op: 'updateVvl', id: 'vvl_customer_status', set: { description: 'Lifecycle.' } }, { op: 'updateVvl', id: 'tbl_customer_status', set: { name: 'x' } }],
  ['removeVvl', [{ op: 'assignVvl', attributeId: 'att_status', vvlRef: null }], { op: 'removeVvl', id: 'vvl_customer_status' }, { op: 'removeVvl', id: 'tbl_customer_status' }],
  ['addVvlValue', [], { op: 'addVvlValue', vvlId: 'vvl_customer_status', code: 'DORMANT', index: 1, fields: { label: 'Dormant' } }, { op: 'addVvlValue', vvlId: 'tbl_customer_status', code: 'X' }],
  ['updateVvlValue', [], { op: 'updateVvlValue', vvlId: 'vvl_customer_status', code: 'ACTIVE', set: { weight: 3 }, unset: ['label'] }, { op: 'updateVvlValue', vvlId: 'tbl_customer_status', code: 'ACTIVE', set: { weight: 3 } }],
  ['moveVvlValue', [], { op: 'moveVvlValue', vvlId: 'vvl_customer_status', code: 'CLOSED', index: 0 }, { op: 'moveVvlValue', vvlId: 'tbl_customer_status', code: 'CLOSED', index: 0 }],
  ['deprecateVvlValue', [], { op: 'deprecateVvlValue', vvlId: 'vvl_customer_status', code: 'ACTIVE', effectiveTo: '2027-01-01' }, { op: 'deprecateVvlValue', vvlId: 'tbl_customer_status', code: 'ACTIVE' }],
  ['removeVvlValue', [], { op: 'removeVvlValue', vvlId: 'vvl_customer_status', code: 'PROSPECT' }, { op: 'removeVvlValue', vvlId: 'tbl_customer_status', code: 'PROSPECT' }],
  ['assignVvl', [], { op: 'assignVvl', attributeId: 'att_birth_date', vvlRef: 'vvl_customer_status' }, { op: 'assignVvl', attributeId: 'col_customer__birth_date', vvlRef: null }],
  ['setPhysicalization', [], { op: 'setPhysicalization', target: 'obj_customer', physicalization: null }, { op: 'setPhysicalization', target: 'tbl_customer', physicalization: null }],
  ['setLayers', [], { op: 'setLayers', id: 'obj_address', layers: ['conceptual', 'logical'] }, { op: 'setLayers', id: 'tbl_address', layers: ['logical'] }],
  ['setLayout', [], { op: 'setLayout', diagramId: 'dgm_main', nodes: [{ ref: 'obj_address', x: 40, y: 60 }] }, null], // table nodes are allowed (D65)
  ['addDiagram', [], { op: 'addDiagram', name: 'Addresses', nodes: [{ ref: 'obj_address', x: 40, y: 20 }], tags: ['party', 'core'] }, null],
  ['updateDiagram', [], { op: 'updateDiagram', id: 'dgm_main', set: { name: 'Overview', tags: ['party', 'core'] } }, null],
  ['updateDiagram (unset tags)', [{ op: 'updateDiagram', id: 'dgm_main', set: { tags: ['core'] } }], { op: 'updateDiagram', id: 'dgm_main', unset: ['tags'] }, null],
  ['updateObject (tags)', [{ op: 'updateObject', id: 'obj_address', set: { tags: ['geo'] } }], { op: 'updateObject', id: 'obj_address', set: { tags: ['party', 'core'] } }, null],
  ['removeDiagram', [{ op: 'addDiagram', name: 'Archive' }], { op: 'removeDiagram', id: 'dgm_main' }, null],
  ['addImport', [],{ op: 'addImport', model: 'product', vvls: ['vvl_product_type'] }, { op: 'addImport', model: 'product', vvls: ['tbl_product'] }],
  ['removeImport', [{ op: 'assignVvl', attributeId: 'att_country', vvlRef: null }], { op: 'removeImport', model: 'reference' }, null],
  ['updateSettings', [], { op: 'updateSettings', set: { ddl: { catalog: 'lending', checks: false } } }, null],
  ['updateSettings (unset)', [{ op: 'updateSettings', set: { ddl: { schema: 'loans' } } }], { op: 'updateSettings', unset: ['ddl'] }, null],
];
const registryCases: Case<RegistryOp>[] = [
  ['addModel', [], { op: 'addModel', id: 'loan', path: 'loan/loan.model.json', dq: 'loan/loan.dq.json' }, null],
  ['removeModel', [], { op: 'removeModel', id: 'reference' }, null],
  ['addLink', [], { op: 'addLink', from: 'customer:obj_customer', to: 'reference:obj_country', relationship: 'resident of', cardinality: '1:N' }, { op: 'addLink', from: 'customer:tbl_customer', to: 'reference:obj_country', relationship: 'x', cardinality: '1:N' }],
  ['removeLink', [], { op: 'removeLink', id: 'lnk_holds' }, null],
];

function setupOk<D, O extends { op: string }>(doc: D, ops: O[], kind: DocumentKind<D, O>): D {
  const r = applyOps(doc, ops, kind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
}

describe.each([
  ['model', model, modelCases, modelKind],
  ['registry', registry, registryCases, registryKind],
] as const)('%s ops', (_name, base, cases, kind) => {
  const k = kind as unknown as DocumentKind<unknown, { op: string }>;
  const text = (d: unknown) => serialize(d, k as DocumentKind<unknown, never>);

  it('covers every op in the family', () => {
    expect([...new Set(cases.map((c) => c[2].op))].sort()).toEqual(Object.keys(kind.ops).sort());
  });

  it.each(cases.map((c) => [c[0], c] as const))('%s: inverse(apply) restores the bytes', (_op, [, setup, op]) => {
    const before = setupOk(base.doc as unknown, setup, k);
    const r = applyOps(before, [op], k);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(text(r.doc)).not.toBe(text(before));
    const back = applyOps(r.doc, r.inverse, k);
    if (!back.ok) throw new Error(JSON.stringify(back.errors));
    expect(text(back.doc)).toBe(text(before));
  });

  it.each(cases.filter((c) => c[3]).map((c) => [c[0], c[3]] as const))('%s: validate rejects a physical target (D23)', (name, op) => {
    const def = (k.ops as Record<string, { validate: (d: unknown, o: unknown, c: object) => { code: string }[] }>)[name]!;
    expect(def.validate(base.doc, op, {}).map((d) => d.code)).toEqual(['OP_PHYSICAL_TARGET']);
  });

  it('random batches: inverse(apply) restores the bytes', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...cases.flatMap((c) => [...c[1], c[2]])), { maxLength: 8 }), (ops) => {
        const r = applyOps(base.doc as unknown, ops, k);
        if (!r.ok) return;
        const back = applyOps(r.doc, r.inverse, k);
        expect(back.ok && text(back.doc)).toBe(base.text);
      }),
    );
  });
});

describe('applyOps on the model', () => {
  const tenOps = (): ModelOp[] =>
    Array.from({ length: 10 }, (_, i) => ({ op: 'updateObject', id: 'obj_customer', set: { description: `v${i}` } }) as ModelOp);

  it('rejects a batch of ten with op 6 invalid: opIndex 6, nothing changed', () => {
    const ops = tenOps();
    ops[6] = { op: 'removeAttribute', id: 'att_missing' };
    const r = applyOps(model.doc, ops, modelKind);
    expect(!r.ok && r.errors.map((e) => [e.code, e.opIndex])).toEqual([['OP_TARGET_NOT_FOUND', 6]]);
    expect(mtext(model.doc)).toBe(model.text);
  });

  it('attributes an error found only in the final state to the last op touching it', () => {
    const ops = tenOps();
    // decimal needs precision and scale: each op is locally fine, the final document is not.
    ops[6] = { op: 'updateAttribute', id: 'att_birth_date', set: { logicalType: 'decimal' } };
    const r = applyOps(model.doc, ops, modelKind);
    expect(!r.ok && r.errors.map((e) => [e.code, e.objectId, e.opIndex])).toContainEqual(['SCHEMA_INVALID', 'att_birth_date', 6]);
    expect(mtext(model.doc)).toBe(model.text);
  });

  it('reports OP_UNKNOWN instead of throwing', () => {
    const r = applyOps(model.doc, [{ op: 'addPhysicalColumn' } as unknown as ModelOp], modelKind);
    expect(!r.ok && r.errors.map((e) => [e.code, e.opIndex])).toEqual([['OP_UNKNOWN', 0]]);
  });

  it('assigns ids with numeric suffixes and returns them in applied', () => {
    const r = applyOps(
      model.doc,
      [
        { op: 'addObject', name: 'Customer', layers: ['logical'] },
        { op: 'addAttribute', objectId: 'obj_customer_2', name: 'Status', logicalType: 'string' },
      ],
      modelKind,
    );
    expect(r.ok && r.applied.map((o) => ('id' in o ? o.id : undefined))).toEqual(['obj_customer_2', 'att_status_2']);
  });

  it('addObject with inline attributes (D72): ids in array order, one removeObject inverse, taken ids rejected', () => {
    const op: ModelOp = {
      op: 'addObject',
      name: 'Loan',
      layers: ['logical'],
      attributes: [{ name: 'Status', logicalType: 'string' }, { id: 'att_status_3', name: 'Code', logicalType: 'string' }, { name: 'Status', logicalType: 'string' }],
      physicalization: { pattern: '1:1' },
    };
    const r = applyOps(model.doc, [op], modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    // att_status is in the model, att_status_3 is explicit later in the array.
    expect(r.applied[0]!.op === 'addObject' && r.applied[0]!.attributes!.map((a) => a.id)).toEqual(['att_status_2', 'att_status_3', 'att_status_4']);
    expect(r.doc.objects.at(-1)!.physicalization).toEqual({ pattern: '1:1' });
    expect(r.inverse).toEqual([{ op: 'removeObject', id: 'obj_loan' }]);
    const bad = (attributes: { id?: string; name: string; logicalType: 'string' }[]) => {
      const x = applyOps(model.doc, [{ op: 'addObject', name: 'Loan', layers: ['logical'], attributes } as ModelOp], modelKind);
      return !x.ok && x.errors.map((e) => [e.code, e.path, e.objectId]);
    };
    expect(bad([{ id: 'att_status', name: 'S', logicalType: 'string' }])).toEqual([['OP_ID_TAKEN', expect.stringMatching(/^\/objects\/\d+\/attributes\/\d+$/), 'att_status']]);
    expect(bad([{ id: 'att_x', name: 'X', logicalType: 'string' }, { id: 'att_x', name: 'Y', logicalType: 'string' }])).toEqual([['OP_ID_TAKEN', `/objects/${model.doc.objects.length}/attributes/1`, 'att_x']]);
  });

  it('addObject physicalization fails the same shape check as setPhysicalization (D72)', () => {
    const codes = (ops: ModelOp[]) => {
      const x = applyText('model', model.text, ops);
      return !x.ok && [...new Set(x.errors.map((e) => e.code))];
    };
    const bridge = { pattern: 'bridge' } as never;
    const inline = codes([{ op: 'addObject', name: 'Loan', layers: ['logical'], physicalization: bridge }]);
    expect(inline).toBeTruthy();
    expect(inline).toEqual(codes([{ op: 'addObject', name: 'Loan', layers: ['logical'] }, { op: 'setPhysicalization', target: 'obj_loan', physicalization: bridge }]));
  });

  it('adds a diagram with a slug id, suffixed on collision, and rejects a taken id or an unknown node', () => {
    const r = applyOps(model.doc, [{ op: 'addDiagram', name: 'Main' }], modelKind);
    expect(r.ok && r.applied).toEqual([{ op: 'addDiagram', id: 'dgm_main_2', name: 'Main' }]);
    expect(r.ok && r.doc.diagrams.at(-1)).toEqual({ id: 'dgm_main_2', name: 'Main', nodes: [] });
    const bad = (op: ModelOp) => {
      const x = applyOps(model.doc, [op], modelKind);
      return !x.ok && x.errors.map((e) => [e.code, e.objectId]);
    };
    expect(bad({ op: 'addDiagram', id: 'dgm_main', name: 'Again' })).toEqual([['OP_ID_TAKEN', 'dgm_main']]);
    expect(bad({ op: 'addDiagram', name: 'X', nodes: [{ ref: 'obj_gone', x: 0, y: 0 }] })).toEqual([['OP_TARGET_NOT_FOUND', 'obj_gone']]);
    expect(bad({ op: 'updateDiagram', id: 'dgm_gone', set: { name: 'X' } })).toEqual([['OP_TARGET_NOT_FOUND', 'dgm_gone']]);
    expect(bad({ op: 'removeDiagram', id: 'dgm_gone' })).toEqual([['OP_TARGET_NOT_FOUND', 'dgm_gone']]);
  });

  it('places generated tables by tbl_ id (D65) without touching the physical section', () => {
    const at = (ref: string, x = 0) => ({ ref, x, y: 0 });
    const ok = applyOps(model.doc, [{ op: 'setLayout', diagramId: 'dgm_main', nodes: [at('obj_customer'), at('tbl_address', 200)] }], modelKind);
    if (!ok.ok) throw new Error(JSON.stringify(ok.errors));
    expect(ok.doc.diagrams[0]!.nodes).toContainEqual(at('tbl_address', 200));
    expect(ok.doc.physical).toEqual(model.doc.physical);
    expect(applyOps(model.doc, [{ op: 'addDiagram', name: 'Tables', nodes: [at('tbl_address')] }], modelKind).ok).toBe(true);
    const codes = (op: ModelOp) => {
      const x = applyOps(model.doc, [op], modelKind);
      return !x.ok && x.errors.map((e) => [e.code, e.objectId]);
    };
    expect(codes({ op: 'addDiagram', name: 'X', nodes: [at('tbl_gone')] })).toEqual([['OP_TARGET_NOT_FOUND', 'tbl_gone']]);
    expect(codes({ op: 'setLayout', diagramId: 'dgm_main', nodes: [at('tbl_gone')] })).toEqual([['OP_TARGET_NOT_FOUND', 'tbl_gone']]);
    // A table node re-physicalization left stale is ignored by validation and may stay until the next save.
    const stale = structuredClone(model.doc);
    stale.diagrams[0]!.nodes.push(at('tbl_gone'));
    const kept = applyOps(stale, [{ op: 'setLayout', diagramId: 'dgm_main', nodes: [at('obj_customer', 20), at('tbl_gone')] }], modelKind);
    expect(kept.ok).toBe(true);
  });

  it('removeDiagram inverse restores the name and nodes', () => {
    const r = applyOps(model.doc, [{ op: 'removeDiagram', id: 'dgm_main' }], modelKind);
    expect(r.ok && r.inverse).toEqual([{ op: 'addDiagram', ...model.doc.diagrams[0] }]);
  });

  it('rejects removing a referenced attribute', () => {
    const r = applyOps(model.doc, [{ op: 'removeAttribute', id: 'att_status' }], modelKind);
    expect(!r.ok && r.errors[0]?.code).toBe('OP_STILL_REFERENCED');
  });
});

describe('applyText', () => {
  it('applies, serializes canonically and reports changed', () => {
    const r = applyText('model', model.text, [{ op: 'updateObject', id: 'obj_customer', set: { name: 'Client' } }]);
    expect(r.ok && r.changed).toBe(true);
    expect(r.ok && r.text.includes('"name": "Client"')).toBe(true);
    const same = applyText('model', model.text, []);
    expect(same).toEqual({ ok: true, text: model.text, applied: [], inverse: [], changed: false });
  });

  it('rejects an op that fails the ops schema with its opIndex', () => {
    const r = applyText('model', model.text, [{ op: 'setLayers', id: 'obj_customer', layers: ['logical'] }, { op: 'addObject', layers: ['physical'] }]);
    expect(!r.ok && r.errors.every((e) => e.code === 'SCHEMA_INVALID' && e.opIndex === 1)).toBe(true);
  });

  it('applies registry ops', () => {
    const r = applyText('registry', registry.text, [{ op: 'addModel', id: 'loan', path: 'loan/loan.model.json' }]);
    expect(r.ok && r.inverse).toEqual([{ op: 'removeModel', id: 'loan' }]);
  });
});
