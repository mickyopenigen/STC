import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyOps, diag, load, serialize, uniqueId, type DocumentKind } from '../src/index.js';

// A toy kind exercises the generic engine; the real model/registry op families land in #9.
interface Toy {
  formatVersion: string;
  items: { id: string; n: number }[];
}
type ToyOp = { op: 'add'; id?: string; name: string } | { op: 'set'; id: string; n: number } | { op: 'remove'; id: string };

const find = (d: Toy, id: string | undefined) => d.items.find((x) => x.id === id);
const toy: DocumentKind<Toy, ToyOp> = {
  kind: 'model',
  formatVersions: ['1'],
  validateSchema: (v) =>
    (v as Toy).items.flatMap((x, i) => (x.n < 0 ? [diag('SCHEMA_INVALID', `/items/${i}/n`, x.id, 'n must be >= 0')] : [])),
  sectionOrder: ['formatVersion', 'items'],
  collections: [{ pointer: '/items', idKey: 'id', order: 'byId' }],
  normalize: (d) => d,
  ops: {
    add: {
      op: 'add',
      resolve: (d, o) => ({ ...o, id: o.id ?? uniqueId('itm', o.name, new Set(d.items.map((x) => x.id))) }),
      validate: (d, o) => (find(d, o.id) ? [diag('SCHEMA_INVALID', '/items', o.id ?? null, 'id taken')] : []),
      apply: (d, o) => ({ ...d, items: [...d.items, { id: o.id as string, n: 0 }] }),
      inverse: (_d, o) => [{ op: 'remove', id: o.id as string }],
    },
    set: {
      op: 'set',
      validate: (d, o) => (find(d, o.id) ? [] : [diag('SCHEMA_INVALID', '/items', o.id, 'not found')]),
      apply: (d, o) => ({ ...d, items: d.items.map((x) => (x.id === o.id ? { ...x, n: o.n } : x)) }),
      inverse: (d, o) => [{ op: 'set', id: o.id, n: find(d, o.id)?.n ?? 0 }],
    },
    remove: {
      op: 'remove',
      validate: (d, o) => (find(d, o.id) ? [] : [diag('SCHEMA_INVALID', '/items', o.id, 'not found')]),
      apply: (d, o) => ({ ...d, items: d.items.filter((x) => x.id !== o.id) }),
      inverse: (d, o) => {
        const x = find(d, o.id) as { id: string; n: number };
        return [{ op: 'add', id: x.id, name: x.id }, { op: 'set', id: x.id, n: x.n }];
      },
    },
  },
  rules: [],
};
const base: Toy = { formatVersion: '1.0', items: [{ id: 'itm_a', n: 1 }] };

describe('load', () => {
  it('returns the parsed doc when it passes the schema', () => {
    expect(load('{"formatVersion":"1.3","items":[]}', toy as DocumentKind<Toy, never>)).toEqual({
      ok: true,
      doc: { formatVersion: '1.3', items: [] },
    });
  });
});

describe('applyOps', () => {
  it('assigns IDs, applies in order and returns the inverse batch', () => {
    const r = applyOps(base, [{ op: 'add', name: 'A' }, { op: 'set', id: 'itm_a_2', n: 5 }], toy);
    expect(r).toEqual({
      ok: true,
      doc: { formatVersion: '1.0', items: [{ id: 'itm_a', n: 1 }, { id: 'itm_a_2', n: 5 }] },
      applied: [{ op: 'add', id: 'itm_a_2', name: 'A' }, { op: 'set', id: 'itm_a_2', n: 5 }],
      inverse: [{ op: 'set', id: 'itm_a_2', n: 0 }, { op: 'remove', id: 'itm_a_2' }],
    });
  });

  it('is all-or-nothing and tags the failing op index', () => {
    const ops: ToyOp[] = Array.from({ length: 10 }, (_, i) => ({ op: 'set', id: 'itm_a', n: i }));
    ops[6] = { op: 'set', id: 'itm_missing', n: 0 };
    const r = applyOps(base, ops, toy);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.map((e) => e.opIndex)).toEqual([6]);
    expect(base).toEqual({ formatVersion: '1.0', items: [{ id: 'itm_a', n: 1 }] });
  });

  it('rejects a batch whose final state fails the schema', () => {
    const r = applyOps(base, [{ op: 'set', id: 'itm_a', n: -1 }], toy);
    expect(!r.ok && r.errors.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual([
      { code: 'SCHEMA_INVALID', path: '/items/0/n', objectId: 'itm_a' },
    ]);
  });

  it('inverse(apply) restores the document byte-for-byte', () => {
    const op = fc.oneof(
      fc.record({ op: fc.constant('add' as const), name: fc.constantFrom('a', 'b', 'c') }),
      fc.record({ op: fc.constant('set' as const), id: fc.constantFrom('itm_a', 'itm_b'), n: fc.nat(9) }),
      fc.record({ op: fc.constant('remove' as const), id: fc.constantFrom('itm_a', 'itm_b') }),
    );
    const text = (d: Toy) => serialize(d, toy as DocumentKind<Toy, never>);
    fc.assert(
      fc.property(fc.array(op, { maxLength: 8 }), (ops) => {
        const r = applyOps(base, ops, toy);
        if (!r.ok) return;
        const back = applyOps(r.doc, r.inverse, toy);
        expect(back.ok && text(back.doc)).toBe(text(base));
      }),
    );
  });
});
