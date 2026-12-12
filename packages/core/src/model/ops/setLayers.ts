import { notFound, objectIndex, withObject, type ModelOpDef } from './util.js';

export const setLayers: ModelOpDef<'setLayers'> = {
  op: 'setLayers',
  validate: (doc, op) => (objectIndex(doc, op.id) < 0 ? notFound('/objects', op.id, 'object') : []),
  apply: (doc, op) => withObject(doc, objectIndex(doc, op.id), (o) => ({ ...o, layers: op.layers })),
  inverse: (doc, op) => [{ op: 'setLayers', id: op.id, layers: doc.objects[objectIndex(doc, op.id)]!.layers }],
};
