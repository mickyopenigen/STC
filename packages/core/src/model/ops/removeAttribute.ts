import { addAttributeOp, attributeAt, notFound, refersTo, removeAt, stillReferenced, withObject, type ModelOpDef } from './util.js';

/** Rejected while referenced, including by its own object's businessKey or physicalization params. */
export const removeAttribute: ModelOpDef<'removeAttribute'> = {
  op: 'removeAttribute',
  validate(doc, op) {
    const at = attributeAt(doc, op.id);
    if (!at) return notFound('/objects', op.id, 'attribute');
    return stillReferenced(doc, op.id, refersTo(doc, new Set([op.id])), `/objects/${at[0]}/attributes/${at[1]}`, op);
  },
  apply(doc, op) {
    const [oi, ai] = attributeAt(doc, op.id)!;
    return withObject(doc, oi, (o) => ({ ...o, attributes: removeAt(o.attributes, ai) }));
  },
  inverse(doc, op) {
    const [oi, ai] = attributeAt(doc, op.id)!;
    const o = doc.objects[oi]!;
    return [addAttributeOp(o.id, o.attributes[ai]!, ai)];
  },
};
