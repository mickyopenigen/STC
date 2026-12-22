import { attributeAt, notFound, patch, vvlIndex, withAttribute, type ModelOpDef } from './util.js';

/** null unassigns. Qualified refs (`<model>:vvl_…`) are checked by the registry rules (#10). */
export const assignVvl: ModelOpDef<'assignVvl'> = {
  op: 'assignVvl',
  validate(doc, op) {
    if (!attributeAt(doc, op.attributeId)) return notFound('/objects', op.attributeId, 'attribute');
    const local = op.vvlRef !== null && !op.vvlRef.includes(':');
    return local && vvlIndex(doc, op.vvlRef!) < 0 ? notFound('/vvls', op.vvlRef!, 'code list') : [];
  },
  apply: (doc, op) =>
    withAttribute(doc, attributeAt(doc, op.attributeId)!, (a) =>
      op.vvlRef === null ? patch(a, {}, ['vvlRef']) : { ...a, vvlRef: op.vvlRef },
    ),
  inverse(doc, op) {
    const [oi, ai] = attributeAt(doc, op.attributeId)!;
    return [{ op: 'assignVvl', attributeId: op.attributeId, vvlRef: doc.objects[oi]!.attributes[ai]!.vvlRef ?? null }];
  },
};
