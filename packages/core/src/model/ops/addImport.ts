import { taken, type ModelOpDef } from './util.js';

export const addImport: ModelOpDef<'addImport'> = {
  op: 'addImport',
  validate(doc, op) {
    const ii = doc.imports.findIndex((i) => i.model === op.model);
    return ii >= 0 ? taken(`/imports/${ii}`, op.model) : [];
  },
  apply: (doc, op) => ({ ...doc, imports: [...doc.imports, { model: op.model, vvls: op.vvls }] }),
  inverse: (_doc, op) => [{ op: 'removeImport', model: op.model }],
};
