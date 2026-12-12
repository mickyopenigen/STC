import { notFound, objectIndex, patch, unpatch, withObject, type ModelOpDef } from './util.js';

export const updateObject: ModelOpDef<'updateObject'> = {
  op: 'updateObject',
  validate: (doc, op) => (objectIndex(doc, op.id) < 0 ? notFound('/objects', op.id, 'object') : []),
  apply: (doc, op) => withObject(doc, objectIndex(doc, op.id), (o) => patch(o, op.set, op.unset)),
  inverse: (doc, op) => [{ op: 'updateObject', id: op.id, ...unpatch(doc.objects[objectIndex(doc, op.id)]!, op.set, op.unset) }],
};
