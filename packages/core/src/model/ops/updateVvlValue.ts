import { missingValue, patch, unpatch, valueAt, withValue, type ModelOpDef } from './util.js';

export const updateVvlValue: ModelOpDef<'updateVvlValue'> = {
  op: 'updateVvlValue',
  validate: (doc, op) => missingValue(doc, op.vvlId, op.code),
  apply(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return withValue(doc, vi, ci, (v) => patch(v, op.set, op.unset));
  },
  inverse(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return [{ op: 'updateVvlValue', vvlId: op.vvlId, code: op.code, ...unpatch(doc.vvls[vi]!.values[ci]!, op.set, op.unset) }];
  },
};
