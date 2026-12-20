import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { load, modelKind, serialize, validateText } from '../src/index.js';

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
