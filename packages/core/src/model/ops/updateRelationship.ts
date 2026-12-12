import { endpointsExist } from './addRelationship.js';
import { notFound, patch, relIndex, unpatch, type ModelOpDef } from './util.js';

export const updateRelationship: ModelOpDef<'updateRelationship'> = {
  op: 'updateRelationship',
  validate: (doc, op) =>
    relIndex(doc, op.id) < 0 ? notFound('/relationships', op.id, 'relationship') : endpointsExist(doc, op.set?.from, op.set?.to),
  apply: (doc, op) => ({
    ...doc,
    relationships: doc.relationships.map((r) => (r.id === op.id ? patch(r, op.set, op.unset) : r)),
  }),
  inverse: (doc, op) => [
    { op: 'updateRelationship', id: op.id, ...unpatch(doc.relationships[relIndex(doc, op.id)]!, op.set, op.unset) },
  ],
};
