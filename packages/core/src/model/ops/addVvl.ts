import { uniqueId } from '../../ids/slug.js';
import { omit, taken, vvlIndex, type ModelOpDef } from './util.js';

export const addVvl: ModelOpDef<'addVvl'> = {
  op: 'addVvl',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('vvl', op.name, new Set(doc.vvls.map((v) => v.id))) }),
  validate(doc, op) {
    const vi = vvlIndex(doc, op.id!);
    return vi >= 0 ? taken(`/vvls/${vi}`, op.id!) : [];
  },
  apply: (doc, op) => ({ ...doc, vvls: [...doc.vvls, { ...omit(op, 'op'), id: op.id!, values: op.values ?? [] }] }),
  inverse: (_doc, op) => [{ op: 'removeVvl', id: op.id! }],
};
