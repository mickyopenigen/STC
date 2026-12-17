import type { RegistryDoc, RegistryOp } from '@stc/schema';
import type { OpDef, OpFamily } from '../doc/kind.js';
import { uniqueId } from '../ids/slug.js';
import { parseRef } from '../ids/refs.js';
import { diag } from '../validate/codes.js';
import { guardPhysical, notFound, omit, taken } from '../model/ops/util.js';

type Def<K extends RegistryOp['op']> = OpDef<RegistryDoc, Extract<RegistryOp, { op: K }>, RegistryOp>;
const modelIndex = (doc: RegistryDoc, id: string): number => doc.models.findIndex((m) => m.id === id);
const linkIndex = (doc: RegistryDoc, id: string): number => doc.links.findIndex((l) => l.id === id);

const addModel: Def<'addModel'> = {
  op: 'addModel',
  validate(doc, op) {
    const mi = modelIndex(doc, op.id);
    return mi >= 0 ? taken(`/models/${mi}`, op.id) : [];
  },
  apply: (doc, op) => ({ ...doc, models: [...doc.models, omit(op, 'op')] }),
  inverse: (_doc, op) => [{ op: 'removeModel', id: op.id }],
};

/** Inverse of addModel; rejected while a link names the model as an endpoint or owner. */
const removeModel: Def<'removeModel'> = {
  op: 'removeModel',
  validate(doc, op) {
    if (modelIndex(doc, op.id) < 0) return notFound('/models', op.id, 'model');
    const uses = doc.links.filter((l) => parseRef(l.from).modelId === op.id || parseRef(l.to).modelId === op.id || l.physicalization?.owner === op.id);
    if (!uses.length) return [];
    const ids = uses.map((l) => l.id);
    const fix = { title: `Remove ${ids.join(', ')}, then removeModel`, ops: [...ids.map((id) => ({ op: 'removeLink', id })), op] };
    return [
      diag('OP_STILL_REFERENCED', `/links/${doc.links.indexOf(uses[0]!)}`, op.id, `${op.id} is still used by ${ids.join(', ')}.`, `Remove ${ids.join(', ')} (removeLink) earlier in the batch.`, [fix]),
    ];
  },
  apply: (doc, op) => ({ ...doc, models: doc.models.filter((m) => m.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addModel', ...doc.models[modelIndex(doc, op.id)]! }],
};

/** Endpoint models must be registered; endpoint objects are checked through the RegistryView by the rules (#10). */
const addLink: Def<'addLink'> = {
  op: 'addLink',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('lnk', op.relationship, new Set(doc.links.map((l) => l.id))) }),
  validate(doc, op) {
    const li = linkIndex(doc, op.id!);
    if (li >= 0) return taken(`/links/${li}`, op.id!);
    return [op.from, op.to].flatMap((ref) => {
      const { modelId } = parseRef(ref);
      return modelId !== null && modelIndex(doc, modelId) >= 0 ? [] : notFound('/models', modelId ?? ref, 'model');
    });
  },
  apply: (doc, op) => ({ ...doc, links: [...doc.links, { ...omit(op, 'op'), id: op.id! }] }),
  inverse: (_doc, op) => [{ op: 'removeLink', id: op.id! }],
};

const removeLink: Def<'removeLink'> = {
  op: 'removeLink',
  validate: (doc, op) => (linkIndex(doc, op.id) < 0 ? notFound('/links', op.id, 'link') : []),
  apply: (doc, op) => ({ ...doc, links: doc.links.filter((l) => l.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addLink', ...doc.links[linkIndex(doc, op.id)]! }],
};

export const registryOps: OpFamily<RegistryDoc, RegistryOp> = guardPhysical({ addModel, removeModel, addLink, removeLink });
