import type { ModelOp } from '@stc/schema';
import { addAttributeOp, notFound, objectIndex, refersTo, stillReferenced, type ModelOpDef } from './util.js';

/** Rejected while anything outside the object references it or its attributes (Decision 10). */
export const removeObject: ModelOpDef<'removeObject'> = {
  op: 'removeObject',
  validate(doc, op) {
    const oi = objectIndex(doc, op.id);
    if (oi < 0) return notFound('/objects', op.id, 'object');
    const ids = new Set([op.id, ...doc.objects[oi]!.attributes.map((a) => a.id)]);
    return stillReferenced(doc, op.id, refersTo(doc, ids), `/objects/${oi}`, op);
  },
  apply: (doc, op) => ({ ...doc, objects: doc.objects.filter((o) => o.id !== op.id) }),
  inverse(doc, op) {
    const { id, name, layers, attributes, physicalization, ...fields } = doc.objects[objectIndex(doc, op.id)]!;
    const ops: ModelOp[] = [{ op: 'addObject', id, name, layers, fields }, ...attributes.map((a) => addAttributeOp(id, a))];
    return physicalization ? [...ops, { op: 'setPhysicalization', target: id, physicalization }] : ops;
  },
};
