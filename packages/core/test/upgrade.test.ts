import { readdirSync, readFileSync } from 'node:fs';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { load, modelKind, physicalize, serialize, validateText } from '../src/index.js';

// #120 / D67: object businessKey from files before formatVersion 1.8 is upgraded to keyRole primary on load.
const current = readFileSync(new URL('./fixtures/errors/DQ_CHECK_INVALID/model.json', import.meta.url), 'utf8');
type Json = { objects: { id: string; businessKey?: string[]; attributes: { id: string; keyRole?: string; nullable?: boolean }[] }[] };
const borrower = (d: Json) => d.objects.find((o) => o.id === 'obj_borrower')!;
const old = (edit: (o: Json['objects'][number]) => void): string => {
  const d = JSON.parse(current) as Json;
  edit(borrower(d));
  return JSON.stringify(d);
};
const canonical = (text: string): string => {
  const r = load(text, modelKind);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return serialize(r.doc, modelKind);
};

describe('businessKey upgrade (D67)', () => {
  it('turns a businessKey-only object into primary-key attributes; physical stays current, output is deterministic', () => {
    const before = old((o) => {
      o.businessKey = ['att_borrower_number'];
      delete o.attributes.find((a) => a.id === 'att_borrower_number')!.keyRole;
    });
    expect(canonical(before)).toBe(canonical(current));
    expect(canonical(canonical(before))).toBe(canonical(before));
    expect(validateText('model', canonical(before), { gate: 'validate' }).map((d) => d.code)).not.toContain('PHYSICAL_DRIFT');
  });

  it('drops a businessKey equal to the primary-key attributes', () => {
    expect(canonical(old((o) => (o.businessKey = ['att_borrower_number'])))).toBe(canonical(current));
  });

  it('pins an unset nullable to true so the physical column does not change', () => {
    const r = load(old((o) => {
      o.businessKey = ['att_borrower_number'];
      const a = o.attributes.find((x) => x.id === 'att_borrower_number')!;
      delete a.keyRole;
      delete a.nullable;
    }), modelKind);
    expect(r.ok && borrower(r.doc as Json).attributes.find((a) => a.id === 'att_borrower_number')).toMatchObject({ keyRole: 'primary', nullable: true });
  });

  it('refuses a businessKey naming an attribute the object does not have', () => {
    const r = load(old((o) => (o.businessKey = ['att_nope'])), modelKind);
    expect(r.ok ? [] : r.errors.map((d) => d.code)).toEqual(['BUSINESS_KEY_CONFLICT']);
  });
});

// #153, #160 / D68: pattern scd2 from files before formatVersion 1.9, and early 1.9 boolean history, load as history scd2.
describe('history upgrade (D68)', () => {
  const root = new URL('../../../', import.meta.url);
  // Every model file in examples/ and the package fixtures; files that are not models (or meant to fail) drop out at load.
  const files = ['examples', ...readdirSync(new URL('packages/', root)).map((p) => `packages/${p}/test/fixtures`)].flatMap((dir) => {
    try {
      return readdirSync(new URL(`${dir}/`, root), { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.json')).map((f) => `${dir}/${f}`);
    } catch {
      return [];
    }
  });
  const models = files.flatMap((f) => {
    const text = readFileSync(new URL(f, root), 'utf8');
    const r = load(text, modelKind);
    return r.ok ? [{ f, text, doc: r.doc as ModelDoc }] : [];
  });
  /** The pre-1.9 form of a loaded model: history on 1:1 written back as pattern scd2. */
  const pre19 = (d: ModelDoc): string =>
    JSON.stringify({
      ...d,
      formatVersion: '1.8',
      objects: d.objects.map((o) => (o.physicalization?.history ? { ...o, physicalization: { ...o.physicalization, history: undefined, pattern: 'scd2' } } : o)),
    });
  /** The early 1.9 form (#153): history as a boolean, with `false` on every object without history. */
  const bool19 = (d: ModelDoc): string =>
    JSON.stringify({ ...d, objects: d.objects.map((o) => (o.physicalization ? { ...o, physicalization: { ...o.physicalization, history: !!o.physicalization.history } } : o)) });
  const withHistory = models.filter((m) => m.doc.objects.some((o) => o.physicalization?.history));

  it('covers the examples and the fixtures that keep history', () => {
    expect(withHistory.map((m) => m.f)).toContain('examples/retail-lending/models/customer/customer.model.json');
    expect(withHistory.length).toBeGreaterThan(5);
  });

  it.each(withHistory.flatMap((m) => [[m.f, 'pre-1.9', pre19(m.doc), m] as const, [m.f, 'boolean', bool19(m.doc), m] as const]))('%s: the %s form loads at 1.9 to the same document and a byte-identical physical layer', (_, __, text, m) => {
    const r = load(text, modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const up = r.doc as ModelDoc;
    expect(up.formatVersion).toBe('1.9');
    expect(serialize({ ...up, formatVersion: m.doc.formatVersion }, modelKind)).toBe(serialize(m.doc, modelKind));
    expect(JSON.stringify(physicalize(up).physical)).toBe(JSON.stringify(physicalize(m.doc).physical));
  });

  it.each(withHistory.filter((m) => m.doc.physical.length).map((m) => [m.f, m] as const))('%s: its stored physical layer is as current after the upgrade as before', (_, m) => {
    const drift = (text: string) => validateText('model', text, { gate: 'validate' }).filter((d) => d.code.startsWith('PHYSICAL_'));
    expect(drift(pre19(m.doc))).toEqual(drift(m.text));
    expect(drift(bool19(m.doc))).toEqual(drift(m.text));
  });

  it('drops history: false', () => {
    const m = withHistory.find((x) => bool19(x.doc).includes('"history":false'))!;
    expect(canonical(bool19(m.doc))).toBe(serialize(m.doc, modelKind));
  });

  it('leaves a file with no scd2 pattern, and its formatVersion, alone', () => {
    const plain = models.find((m) => !m.text.includes('"history"'))!;
    expect(load(plain.text, modelKind)).toMatchObject({ ok: true, doc: { formatVersion: plain.doc.formatVersion } });
  });
});
