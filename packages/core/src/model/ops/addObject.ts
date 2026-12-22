import { uniqueId } from '../../ids/slug.js';
import { attributeAt, objectIndex, taken, type ModelOpDef } from './util.js';

/** Inline attributes and physicalization (D72); the shapes are checked by the op schema and the final document. */
export const addObject: ModelOpDef<'addObject'> = {
  op: 'addObject',
  resolve(doc, op) {
    const id = op.id ?? uniqueId('obj', op.name, new Set(doc.objects.map((o) => o.id)));
    if (!op.attributes) return { ...op, id };
    // Model ids plus earlier ones in the array, so repeated names get deterministic _2 suffixes.
    const ids = new Set([...doc.objects.flatMap((o) => o.attributes.map((a) => a.id)), ...op.attributes.flatMap((a) => (a.id ? [a.id] : []))]);
    const attributes = op.attributes.map((a) => {
      if (a.id) return a;
      const aid = uniqueId('att', a.name, ids);
      ids.add(aid);
      return { ...a, id: aid };
    });
    return { ...op, id, attributes };
  },
  validate(doc, op) {
    const oi = objectIndex(doc, op.id!);
    if (oi >= 0) return taken(`/objects/${oi}`, op.id!);
    const seen = new Set<string>();
    for (const [i, a] of (op.attributes ?? []).entries()) {
      const at = attributeAt(doc, a.id!);
      if (at) return taken(`/objects/${at[0]}/attributes/${at[1]}`, a.id!);
      if (seen.has(a.id!)) return taken(`/objects/${doc.objects.length}/attributes/${i}`, a.id!);
      seen.add(a.id!);
    }
    return [];
  },
  apply: (doc, op) => ({
    ...doc,
    objects: [
      ...doc.objects,
      {
        ...op.fields,
        id: op.id!,
        name: op.name,
        layers: op.layers,
        attributes: (op.attributes ?? []).map(({ id, name, logicalType, fields }) => ({ ...fields, id: id!, name, logicalType })),
        ...(op.physicalization ? { physicalization: op.physicalization } : {}),
      },
    ],
  }),
  inverse: (_doc, op) => [{ op: 'removeObject', id: op.id! }],
};
