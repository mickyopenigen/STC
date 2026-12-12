import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { load, modelKind, ontologyStubKind, registryKind, serialize, toPointer, type DocumentKind } from '../src/index.js';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const kinds: [string, DocumentKind<never, never>][] = [
  ['model', modelKind as DocumentKind<never, never>],
  ['registry', registryKind as DocumentKind<never, never>],
  ['ontology', ontologyStubKind as DocumentKind<never, never>],
];

function mustLoad(text: string, kind: DocumentKind<never, never>): never {
  const r = load(text, kind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 2));
  return r.doc;
}

/** Deterministic PRNG for the shuffles (seeded by fast-check). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function shuffled<T>(xs: readonly T[], r: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
/** Shuffles every object's key order and every byId collection's element order. */
function deepShuffle(v: unknown, kind: DocumentKind<never, never>, r: () => number, path: string[] = []): unknown {
  if (Array.isArray(v)) {
    const byId = kind.collections.some((c) => c.pointer === toPointer(path) && c.order === 'byId');
    return (byId ? shuffled(v, r) : v).map((x) => deepShuffle(x, kind, r, [...path, '*']));
  }
  if (typeof v !== 'object' || v === null) return v;
  const out: Record<string, unknown> = {};
  for (const k of shuffled(Object.keys(v), r)) out[k] = deepShuffle((v as Record<string, unknown>)[k], kind, r, [...path, k]);
  return out;
}

describe.each(kinds)('%s serializer', (name, kind) => {
  const input = read(`./fixtures/docs/${name}.json`);
  const canonical = serialize(mustLoad(input, kind), kind);

  it('matches the golden canonical form', () => {
    expectGolden(import.meta.url, `${name}.canonical.json`, canonical);
  });

  it('round-trips canonical text byte-for-byte', () => {
    expect(serialize(mustLoad(canonical, kind), kind)).toBe(canonical);
  });

  it('is deterministic and does not mutate its input', () => {
    const doc = mustLoad(input, kind);
    const before = JSON.stringify(doc);
    expect(serialize(doc, kind)).toBe(serialize(doc, kind));
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('gives canonical output for any key and byId-collection order', () => {
    const doc = mustLoad(input, kind);
    fc.assert(
      fc.property(fc.integer(), (seed) => serialize(deepShuffle(doc, kind, rng(seed)) as never, kind) === canonical),
      { numRuns: 50 },
    );
  });
});

describe('serializer format details', () => {
  const kind = ontologyStubKind as DocumentKind<never, never>;
  const s = (v: unknown): string => serialize(v as never, kind);

  it('sorts keys by code unit, including integer-like keys', () => {
    expect(s({ b: 1, B: 2, '10': 3, '9': 4, a: { z: 1, y: [] } })).toBe(
      '{\n  "10": 3,\n  "9": 4,\n  "B": 2,\n  "a": {\n    "y": [],\n    "z": 1\n  },\n  "b": 1\n}\n',
    );
  });

  it('puts sections first in descriptor order', () => {
    expect(s({ terms: [], formatVersion: '1.0', $schema: 'x' })).toBe('{\n  "$schema": "x",\n  "formatVersion": "1.0",\n  "terms": []\n}\n');
  });

  it('normalizes -0, keeps shortest numbers, escapes strings like JSON', () => {
    expect(s({ a: -0, b: 1e21, c: 0.1, d: 'é"\n\u2028' })).toBe('{\n  "a": 0,\n  "b": 1e+21,\n  "c": 0.1,\n  "d": "é\\"\\n\u2028"\n}\n');
  });

  it('refuses values JSON cannot hold', () => {
    expect(() => s({ a: Number.NaN })).toThrow(/\/a/);
  });

  it('snaps layout to settings.layout.grid', () => {
    const doc = mustLoad(read('./fixtures/docs/model.json'), modelKind as DocumentKind<never, never>) as unknown as {
      settings: { layout: { grid: number } };
    };
    doc.settings.layout.grid = 50;
    expect(serialize(doc as never, modelKind as DocumentKind<never, never>)).toMatch(/"ref": "product:obj_account",\n\s+"x": 250,/);
  });
});
