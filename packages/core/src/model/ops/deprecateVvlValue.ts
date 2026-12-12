import type { VvlValueFields } from '@stc/schema';
import { missingValue, patch, unpatch, valueAt, withValue, type ModelOpDef, type OpOf } from './util.js';

const deprecation = (op: OpOf<'deprecateVvlValue'>): VvlValueFields => ({
  status: 'deprecated',
  ...(op.effectiveTo === undefined ? {} : { effectiveTo: op.effectiveTo }),
});

/** Sets status deprecated (and effectiveTo when given); the inverse is an updateVvlValue. */
export const deprecateVvlValue: ModelOpDef<'deprecateVvlValue'> = {
  op: 'deprecateVvlValue',
  validate: (doc, op) => missingValue(doc, op.vvlId, op.code),
  apply(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return withValue(doc, vi, ci, (v) => patch(v, deprecation(op)));
  },
  inverse(doc, op) {
    const [vi, ci] = valueAt(doc, op.vvlId, op.code)!;
    return [{ op: 'updateVvlValue', vvlId: op.vvlId, code: op.code, ...unpatch(doc.vvls[vi]!.values[ci]!, deprecation(op)) }];
  },
};
