import type { ModelDoc, ModelOp } from '@stc/schema';
import { notFound, objectIndex, patch, type ModelOpDef } from './util.js';

type Target = { physicalization?: unknown };
const set = <T extends Target>(e: T, p: unknown): T => (p === null ? patch(e, {}, ['physicalization']) : { ...e, physicalization: p });
const current = (doc: ModelDoc, target: string): Target | undefined =>
  doc.objects.find((o) => o.id === target) ?? doc.relationships.find((r) => r.id === target);

/**
 * Targets an object or a relationship (Decision 7); null removes it. A pattern that does not fit the
 * target kind fails the final schema check.
 */
export const setPhysicalization: ModelOpDef<'setPhysicalization'> = {
  op: 'setPhysicalization',
  validate: (doc, op) =>
    current(doc, op.target) ? [] : notFound(op.target.startsWith('rel_') ? '/relationships' : '/objects', op.target, 'object or relationship'),
  apply: (doc, op) =>
    objectIndex(doc, op.target) >= 0
      ? { ...doc, objects: doc.objects.map((o) => (o.id === op.target ? set(o, op.physicalization) : o)) }
      : { ...doc, relationships: doc.relationships.map((r) => (r.id === op.target ? set(r, op.physicalization) : r)) },
  inverse: (doc, op) => [
    { op: 'setPhysicalization', target: op.target, physicalization: current(doc, op.target)?.physicalization ?? null } as ModelOp,
  ],
};
