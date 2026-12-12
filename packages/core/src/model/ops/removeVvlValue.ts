import { missingValue, removeAt, valueAt, withVvl, type ModelOpDef } from './util.js';

/**
 * Inverse of addVvlValue. shortcut: Expr literals using the code are not checked here; the
 * final-state rules (#10) report unknown VVL codes.
 */
export const removeVvlValue: ModelOpDef<'removeVvlValue'> = {
  op: 'removeVvlValue',
  validate: (doc, op) => missingValue(doc, op.vvlId, op.code),
  apply(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return withVvl(doc, vi, (v) => ({ ...v, values: removeAt(v.values, ci) }));
  },
  inverse(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    const { code, ...fields } = doc.vvls[vi]!.values[ci]!;
    return [{ op: 'addVvlValue', vvlId: op.vvlId, code, index: ci, fields }];
  },
};
