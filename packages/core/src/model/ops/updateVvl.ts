import { notFound, patch, unpatch, vvlIndex, withVvl, type ModelOpDef } from './util.js';

export const updateVvl: ModelOpDef<'updateVvl'> = {
  op: 'updateVvl',
  validate: (doc, op) => (vvlIndex(doc, op.id) < 0 ? notFound('/vvls', op.id, 'code list') : []),
  apply: (doc, op) => withVvl(doc, vvlIndex(doc, op.id), (v) => patch(v, op.set, op.unset)),
  inverse: (doc, op) => [{ op: 'updateVvl', id: op.id, ...unpatch(doc.vvls[vvlIndex(doc, op.id)]!, op.set, op.unset) }],
};
