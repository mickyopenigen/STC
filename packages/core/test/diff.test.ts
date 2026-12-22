import { readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { diff, load, modelKind, physicalize, registryKind, type Change } from '../src/index.js';

function model(rel: string): ModelDoc {
  const r = load(readFileSync(new URL(rel, import.meta.url), 'utf8'), modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
  return r.doc;
}
const v1 = model('./fixtures/diff/customer/v1.model.json');
const v2 = model('./fixtures/diff/customer/v2.model.json');
const json = (cs: Change[]): string => JSON.stringify(cs, null, 2) + '\n';
const find = (cs: Change[], kind: string, id: string): Change | undefined => cs.find((c) => c.kind === kind && c.id === id);

describe('diff', () => {
  it('matches the golden for v1 -> v2, with and without layout', () => {
    expectGolden(import.meta.url, 'diff.customer.json', json(diff(v1, v2, modelKind)));
    expectGolden(import.meta.url, 'diff.customer.layout.json', json(diff(v1, v2, modelKind, { includeLayout: true })));
  });

  it('reports a rename as changed name, not remove/add', () => {
    expect(find(diff(v1, v2, modelKind), 'changed', 'obj_address')).toEqual({
      kind: 'changed', section: 'objects', entity: 'object', id: 'obj_address',
      fields: [{ path: '/name', before: 'Address', after: 'Postal address' }],
    });
  });

  it('reports a table renamed by a tableName pin (D71) as a changed table name, not remove/add', () => {
    const fresh = (m: ModelDoc): ModelDoc => ({ ...m, physical: physicalize(m).physical });
    const pinned = { ...v1, objects: v1.objects.map((o) => (o.id === 'obj_address' ? { ...o, physicalization: { pattern: '1:1' as const, params: { tableName: 'postal_address' } } } : o)) };
    const cs = diff(fresh(v1), fresh(pinned), modelKind);
    expect(cs.filter((c) => c.section === 'physical')).toEqual([
      { kind: 'changed', section: 'physical', entity: 'physicalObject', id: 'tbl_address', fields: [{ path: '/name', before: 'address', after: 'postal_address' }] },
    ]);
  });

  it('reports object tags (D66) as a changed field; tag order is not a change', () => {
    const tagged = (tags: string[]): ModelDoc => ({ ...v1, objects: v1.objects.map((o) => (o.id === 'obj_address' ? { ...o, tags } : o)) });
    expect(diff(v1, tagged(['party', 'core']), modelKind)).toEqual([
      { kind: 'changed', section: 'objects', entity: 'object', id: 'obj_address', fields: [{ path: '/tags', after: ['core', 'party'] }] },
    ]);
    expect(diff(tagged(['core', 'party']), tagged(['party', 'core']), modelKind)).toEqual([]);
  });

  it('reports a cross-object attribute move as moved', () => {
    const cs = diff(v1, v2, modelKind);
    expect(find(cs, 'moved', 'att_country')).toEqual({
      kind: 'moved', section: 'objects', entity: 'attribute', id: 'att_country', parentId: 'obj_customer',
      fields: [{ path: 'parentId', before: 'obj_address', after: 'obj_customer' }],
    });
    expect(cs.filter((c) => c.id === 'att_country')).toHaveLength(1);
  });

  it('keys VVL value adds and deprecations by code', () => {
    const cs = diff(v1, v2, modelKind).filter((c) => c.entity === 'vvlValue');
    expect(cs).toEqual([
      { kind: 'added', section: 'vvls', entity: 'vvlValue', id: 'RETAIL', parentId: 'vvl_branch_type' },
      { kind: 'added', section: 'vvls', entity: 'vvlValue', id: 'DORMANT', parentId: 'vvl_customer_status' },
      {
        kind: 'changed', section: 'vvls', entity: 'vvlValue', id: 'PROSPECT', parentId: 'vvl_customer_status',
        fields: [{ path: '/effectiveTo', after: '2026-06-01' }, { path: '/status', after: 'deprecated' }],
      },
    ]);
  });

  it('excludes layout unless asked', () => {
    expect(diff(v1, v2, modelKind).some((c) => c.section === 'layout')).toBe(false);
    expect(diff(v1, v2, modelKind, { includeLayout: true }).filter((c) => c.section === 'layout').length).toBeGreaterThan(0);
  });

  it('is empty for identical documents and ignores non-canonical order', () => {
    expect(diff(v1, v1, modelKind, { includeLayout: true })).toEqual([]);
    const shuffled = { ...v1, objects: [...v1.objects].reverse() };
    expect(diff(v1, shuffled, modelKind)).toEqual([]);
  });

  it('is deterministic and the reverse diff mirrors it', () => {
    expect(json(diff(v1, v2, modelKind))).toBe(json(diff(v1, v2, modelKind)));
    const back = diff(v2, v1, modelKind);
    expect(find(back, 'removed', 'obj_branch')).toBeDefined();
    expect(find(back, 'moved', 'att_country')?.parentId).toBe('obj_address');
  });

  it('matches the golden for subtype.split gaining history on both sides (D68)', () => {
    const cs = diff(model('./__golden__/physical.subtype.split.party.json'), model('./__golden__/physical.subtype.split.history.party.json'), modelKind);
    expectGolden(import.meta.url, 'diff.party.split-history.json', json(cs));
    expect(find(cs, 'added', 'col_person__surrogate_key')).toBeDefined();
  });

  it('works for the registry kind', () => {
    const r = load(readFileSync(new URL('./fixtures/docs/registry.json', import.meta.url), 'utf8'), registryKind);
    if (!r.ok) throw new Error('registry fixture');
    const b = { ...r.doc, links: [] };
    expect(diff(r.doc, b, registryKind).every((c) => c.kind === 'removed' && c.entity === 'link')).toBe(true);
  });
});
