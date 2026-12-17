import type { ModelOp } from '@stc/schema';
import { notFound, refersTo, relIndex, stillReferenced, type ModelOpDef } from './util.js';

export const removeRelationship: ModelOpDef<'removeRelationship'> = {
  op: 'removeRelationship',
  validate(doc, op) {
    const ri = relIndex(doc, op.id);
    if (ri < 0) return notFound('/relationships', op.id, 'relationship');
    return stillReferenced(doc, op.id, refersTo(doc, new Set([op.id])), `/relationships/${ri}`, op);
  },
  apply: (doc, op) => ({ ...doc, relationships: doc.relationships.filter((r) => r.id !== op.id) }),
  inverse(doc, op) {
    const { physicalization, ...rel } = doc.relationships[relIndex(doc, op.id)]!;
    const ops: ModelOp[] = [{ op: 'addRelationship', ...rel }];
    return physicalization ? [...ops, { op: 'setPhysicalization', target: rel.id, physicalization }] : ops;
  },
};
