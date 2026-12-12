import { attributeAt, notFound, patch, unpatch, withAttribute, type ModelOpDef } from './util.js';

export const updateAttribute: ModelOpDef<'updateAttribute'> = {
  op: 'updateAttribute',
  validate: (doc, op) => (attributeAt(doc, op.id) ? [] : notFound('/objects', op.id, 'attribute')),
  apply: (doc, op) => withAttribute(doc, attributeAt(doc, op.id)!, (a) => patch(a, op.set, op.unset)),
  inverse(doc, op) {
    const [oi, ai] = attributeAt(doc, op.id)!;
    return [{ op: 'updateAttribute', id: op.id, ...unpatch(doc.objects[oi]!.attributes[ai]!, op.set, op.unset) }];
  },
};
