import { notFound, stillReferenced, type ModelOpDef } from './util.js';

/** Rejected while a `<model>:vvl_…` ref to one of the imported VVLs remains (imports are VVL lists, D24). */
export const removeImport: ModelOpDef<'removeImport'> = {
  op: 'removeImport',
  validate(doc, op) {
    const imp = doc.imports.find((i) => i.model === op.model);
    if (!imp) return notFound('/imports', op.model, 'import of');
    const refs = new Set(imp.vvls.map((v) => `${op.model}:${v}`));
    return stillReferenced(doc, op.model, (s) => refs.has(s), '/imports', op);
  },
  apply: (doc, op) => ({ ...doc, imports: doc.imports.filter((i) => i.model !== op.model) }),
  inverse: (doc, op) => [{ op: 'addImport', ...doc.imports.find((i) => i.model === op.model)! }],
};
