import { uniqueId } from '../../ids/slug.js';
import { objectIndex, taken, type ModelOpDef } from './util.js';

export const addObject: ModelOpDef<'addObject'> = {
  op: 'addObject',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('obj', op.name, new Set(doc.objects.map((o) => o.id))) }),
  validate(doc, op) {
    const oi = objectIndex(doc, op.id!);
    return oi >= 0 ? taken(`/objects/${oi}`, op.id!) : [];
  },
  apply: (doc, op) => ({
    ...doc,
    objects: [...doc.objects, { ...op.fields, id: op.id!, name: op.name, layers: op.layers, attributes: [] }],
  }),
  inverse: (_doc, op) => [{ op: 'removeObject', id: op.id! }],
};
