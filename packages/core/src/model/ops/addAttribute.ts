import { uniqueId } from '../../ids/slug.js';
import { attributeAt, badIndex, insertAt, notFound, objectIndex, taken, withObject, type ModelOpDef } from './util.js';

/** Attribute ids are unique across the model; appends unless `index` is given. */
export const addAttribute: ModelOpDef<'addAttribute'> = {
  op: 'addAttribute',
  resolve: (doc, op) =>
    op.id ? op : { ...op, id: uniqueId('att', op.name, new Set(doc.objects.flatMap((o) => o.attributes.map((a) => a.id)))) },
  validate(doc, op) {
    const oi = objectIndex(doc, op.objectId);
    if (oi < 0) return notFound('/objects', op.objectId, 'object');
    const at = attributeAt(doc, op.id!);
    if (at) return taken(`/objects/${at[0]}/attributes/${at[1]}`, op.id!);
    const len = doc.objects[oi]!.attributes.length;
    return badIndex(`/objects/${oi}/attributes`, op.id!, op.index ?? len, len);
  },
  apply: (doc, op) =>
    withObject(doc, objectIndex(doc, op.objectId), (o) => ({
      ...o,
      attributes: insertAt(o.attributes, op.index ?? o.attributes.length, {
        ...op.fields,
        id: op.id!,
        name: op.name,
        logicalType: op.logicalType,
      }),
    })),
  inverse: (_doc, op) => [{ op: 'removeAttribute', id: op.id! }],
};
