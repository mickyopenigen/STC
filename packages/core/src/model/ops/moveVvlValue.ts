import { badIndex, insertAt, missingValue, removeAt, valueAt, withVvl, type ModelOpDef } from './util.js';

/** `index` is the position after the value is taken out of the list. */
export const moveVvlValue: ModelOpDef<'moveVvlValue'> = {
  op: 'moveVvlValue',
  validate(doc, op) {
    const missing = missingValue(doc, op.vvlId, op.code);
    if (missing.length) return missing;
    const [vi] = valueAt(doc, op.vvlId, op.code)!;
    return badIndex(`/vvls/${vi}/values`, op.vvlId, op.index, doc.vvls[vi]!.values.length - 1);
  },
  apply(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return withVvl(doc, vi, (v) => ({ ...v, values: insertAt(removeAt(v.values, ci), op.index, v.values[ci]!) }));
  },
  inverse: (doc, op) => [{ op: 'moveVvlValue', vvlId: op.vvlId, code: op.code, index: valueAt(doc, op.vvlId, op.code)![1] }],
};
