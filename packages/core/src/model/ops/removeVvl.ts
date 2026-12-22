import { notFound, refersTo, stillReferenced, vvlIndex, type ModelOpDef } from './util.js';

/** Inverse of addVvl; rejected while an attribute still points at the VVL. */
export const removeVvl: ModelOpDef<'removeVvl'> = {
  op: 'removeVvl',
  validate(doc, op) {
    const vi = vvlIndex(doc, op.id);
    if (vi < 0) return notFound('/vvls', op.id, 'code list');
    return stillReferenced(doc, op.id, refersTo(doc, new Set([op.id])), `/vvls/${vi}`, op);
  },
  apply: (doc, op) => ({ ...doc, vvls: doc.vvls.filter((v) => v.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addVvl', ...doc.vvls[vvlIndex(doc, op.id)]! }],
};
