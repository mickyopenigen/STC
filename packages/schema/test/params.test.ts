// #150: every physicalization param and sub-field carries a plain-language title and a description, which the
// canvas shows as the field label and its help text.
import { describe, expect, it } from 'vitest';
import { objectParams, relationshipParams, type ParamMeta } from '../dist/params.js';
import { schemas } from '../dist/validators.js';

const defs = (schemas.model as { $defs: Record<string, { properties: Record<string, unknown> }> }).$defs;
const params = (defs.objectPhysicalization!.properties.params as { properties: object }).properties;

describe('physicalization param metadata', () => {
  it('covers every param in the schema', () => {
    expect(Object.keys(objectParams).sort()).toEqual(Object.keys(params).sort());
    expect(Object.keys(relationshipParams).sort()).toEqual(Object.keys(defs.relationshipPhysicalizationParams!.properties).sort());
  });

  const entries = (t: Record<string, ParamMeta>): [string, ParamMeta][] =>
    Object.entries(t).flatMap(([k, m]) => [[k, m] as [string, ParamMeta], ...Object.entries(m.fields ?? {}).map(([f, s]) => [`${k}.${f}`, s] as [string, ParamMeta])]);
  it.each([...entries(objectParams), ...entries(relationshipParams)])('%s has a plain-language title and a description', (_k, m) => {
    expect(m.title).toMatch(/\S/);
    // A PascalCase title would name a generated TS type instead (build.mjs).
    expect(m.title).not.toMatch(/^[A-Z][A-Za-z0-9]*$/);
    expect(m.description).toMatch(/\S/);
  });
});
