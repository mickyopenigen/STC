import { badIndex, insertAt, notFound, taken, valueAt, vvlIndex, withVvl, type ModelOpDef } from './util.js';

/** Appends unless `index` is given (author order is meaningful, D50). */
export const addVvlValue: ModelOpDef<'addVvlValue'> = {
  op: 'addVvlValue',
  validate(doc, op) {
    const vi = vvlIndex(doc, op.vvlId);
    if (vi < 0) return notFound('/vvls', op.vvlId, 'code list');
    const at = valueAt(doc, op.vvlId, op.code);
    if (at) return taken(`/vvls/${vi}/values/${at[1]}`, op.vvlId);
    const len = doc.vvls[vi]!.values.length;
    return badIndex(`/vvls/${vi}/values`, op.vvlId, op.index ?? len, len);
  },
  apply: (doc, op) =>
    withVvl(doc, vvlIndex(doc, op.vvlId), (v) => ({
      ...v,
      values: insertAt(v.values, op.index ?? v.values.length, { ...op.fields, code: op.code }),
    })),
  inverse: (_doc, op) => [{ op: 'removeVvlValue', vvlId: op.vvlId, code: op.code }],
};
