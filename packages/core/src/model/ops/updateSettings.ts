import { patch, unpatch, type ModelOpDef } from './util.js';

export const updateSettings: ModelOpDef<'updateSettings'> = {
  op: 'updateSettings',
  validate: () => [],
  apply: (doc, op) => ({ ...doc, settings: patch(doc.settings, op.set, op.unset) }),
  inverse: (doc, op) => [{ op: 'updateSettings', ...unpatch(doc.settings, op.set, op.unset) }],
};
