import { attributeAt, badIndex, insertAt, notFound, objectIndex, removeAt, type ModelOpDef } from './util.js';

/** `index` is the position in the target list after the attribute is taken out of its source. */
export const moveAttribute: ModelOpDef<'moveAttribute'> = {
  op: 'moveAttribute',
  validate(doc, op) {
    const at = attributeAt(doc, op.id);
    if (!at) return notFound('/objects', op.id, 'attribute');
    const ti = objectIndex(doc, op.toObjectId);
    if (ti < 0) return notFound('/objects', op.toObjectId, 'object');
    const len = doc.objects[ti]!.attributes.length - (ti === at[0] ? 1 : 0);
    return badIndex(`/objects/${ti}/attributes`, op.id, op.index, len);
  },
  apply(doc, op) {
    const [oi, ai] = attributeAt(doc, op.id)!;
    const att = doc.objects[oi]!.attributes[ai]!;
    const ti = objectIndex(doc, op.toObjectId);
    const objects = doc.objects.map((o, i) => (i === oi ? { ...o, attributes: removeAt(o.attributes, ai) } : o));
    return { ...doc, objects: objects.map((o, i) => (i === ti ? { ...o, attributes: insertAt(o.attributes, op.index, att) } : o)) };
  },
  inverse(doc, op) {
    const [oi, ai] = attributeAt(doc, op.id)!;
    return [{ op: 'moveAttribute', id: op.id, toObjectId: doc.objects[oi]!.id, index: ai }];
  },
};
