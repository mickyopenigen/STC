import { applyText, physicalizeText } from '@stc/core';
import type { StateMessage } from '@stc/canvas';
import { expect, it } from 'vitest';
import { buildState } from '../src/session.js';
import { session } from './fake.js';

/** 500 objects x 20 attributes, physicalized: the P1 target size. */
function bigModel(): string {
  const empty = JSON.stringify({
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.0',
    model: { id: 'big', name: 'Big' },
    settings: {},
    imports: [],
    vvls: [],
    objects: [],
    relationships: [],
    physical: [],
    diagrams: [],
  });
  const ops = Array.from({ length: 500 }, (_, o) => [
    { op: 'addObject', name: `Entity ${o}`, layers: ['logical'] },
    ...Array.from({ length: 20 }, (_, a) => ({ op: 'addAttribute', objectId: `obj_entity_${o}`, name: `Field ${a}`, logicalType: 'string' })),
  ]).flat();
  const r = applyText('model', empty, ops);
  if (!r.ok) throw new Error(r.errors[0]!.message);
  const p = physicalizeText(r.text);
  if (!p.ok) throw new Error(p.errors[0]!.message);
  return p.text;
}

const ms = (f: () => unknown): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

it('opens a 500-object / 10,000-attribute model in under 3 s and syncs an edit in under 500 ms', async () => {
  const text = bigModel();
  const open = ms(() => buildState(text, 1));
  const { doc, posted, s } = session(text);
  const t = performance.now();
  await s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addAttribute', objectId: 'obj_entity_0', name: 'Extra', logicalType: 'string' }] as never });
  const sync = performance.now() - t;
  expect(doc.edits).toBe(1);
  expect((posted[0] as StateMessage).doc?.objects).toHaveLength(500);
  console.log(`host open ${open.toFixed(0)} ms, op batch -> state ${sync.toFixed(0)} ms, ${(text.length / 1e6).toFixed(1)} MB`);
  // Shared CI runners are slower and noisy: soft 2x there (#22 tracks the trend); the spec budget holds locally.
  const slack = process.env.CI ? 2 : 1;
  expect(open).toBeLessThan(3000 * slack);
  expect(sync).toBeLessThan(500 * slack);
}, 60_000);
