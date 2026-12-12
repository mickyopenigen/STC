import type { ModelDoc } from '@stc/schema';
import { uniqueId } from '../../ids/slug.js';
import type { Diagnostic } from '../../validate/codes.js';
import { notFound, objectIndex, omit, relIndex, taken, type ModelOpDef } from './util.js';

/** Both endpoints must be local objects; cross-model links live in the registry. */
export const endpointsExist = (doc: ModelDoc, ...ids: (string | undefined)[]): Diagnostic[] =>
  ids.flatMap((id) => (id === undefined || objectIndex(doc, id) >= 0 ? [] : notFound('/objects', id, 'object')));

export const addRelationship: ModelOpDef<'addRelationship'> = {
  op: 'addRelationship',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('rel', op.name, new Set(doc.relationships.map((r) => r.id))) }),
  validate(doc, op) {
    const ri = relIndex(doc, op.id!);
    return ri >= 0 ? taken(`/relationships/${ri}`, op.id!) : endpointsExist(doc, op.from, op.to);
  },
  apply: (doc, op) => ({ ...doc, relationships: [...doc.relationships, { ...omit(op, 'op'), id: op.id! }] }),
  inverse: (_doc, op) => [{ op: 'removeRelationship', id: op.id! }],
};
