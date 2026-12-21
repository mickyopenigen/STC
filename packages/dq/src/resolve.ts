import { parseRef, type RegistryView } from '@stc/core';
import type { Attribute, ModelDoc, ModelObject, Vvl } from '@stc/schema';

/** The model a DQ document checks, plus the registry for `<modelId>:<id>` refs. */
export interface Scope {
  model: ModelDoc;
  registry?: RegistryView;
}

/** The model a ref lives in: local (or self-qualified) refs use scope.model, others go through the registry. */
export function modelOf(ref: string, s: Scope): ModelDoc | undefined {
  const { modelId } = parseRef(ref);
  return modelId === null || modelId === s.model.model.id ? s.model : s.registry?.model(modelId);
}

export function findObject(ref: string, s: Scope): { model: ModelDoc; object: ModelObject } | undefined {
  const model = modelOf(ref, s);
  const id = parseRef(ref).id;
  const object = model?.objects.find((o) => o.id === id);
  return model && object ? { model, object } : undefined;
}

export function findAttr(ref: string, s: Scope): { model: ModelDoc; object: ModelObject; attr: Attribute } | undefined {
  const model = modelOf(ref, s);
  const id = parseRef(ref).id;
  for (const object of model?.objects ?? []) {
    const attr = object.attributes.find((a) => a.id === id);
    if (attr) return { model: model!, object, attr };
  }
  return undefined;
}

/** The attribute's VVL, looked up from the attribute's own model (imports are the model validator's concern). */
export function vvlOf(attr: Attribute, attrModel: ModelDoc, s: Scope): Vvl | undefined {
  if (attr.vvlRef === undefined) return undefined;
  const { modelId, id } = parseRef(attr.vvlRef);
  const m = modelId === null ? attrModel : s.registry?.model(modelId);
  return m?.vvls.find((v) => v.id === id);
}

const supertypeOf = (o: ModelObject, m: ModelDoc): ModelObject | undefined => (o.supertype === undefined ? undefined : m.objects.find((x) => x.id === o.supertype));
const keyOf = (o: ModelObject): string[] => o.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.id);

/** Business key of an object with history: its primary-key attributes (D67), else its supertype's, which a subtype's table carries. */
export function businessKey(o: ModelObject, m: ModelDoc): string[] {
  const own = keyOf(o);
  const sup = supertypeOf(o, m);
  return own.length || !sup ? own : keyOf(sup);
}

/** The supertype whose subtype.rollup table holds `o`'s rows, if any. */
export function rolledUpInto(o: ModelObject, m: ModelDoc): ModelObject | undefined {
  const sup = supertypeOf(o, m);
  return sup?.physicalization?.pattern === 'subtype.rollup' ? sup : undefined;
}

/** Keeps history scd2 (D68), so its table has validity intervals; a subtype rolled up into its supertype's table follows the supertype. */
export const isScd2 = (o: ModelObject, m: ModelDoc): boolean => (rolledUpInto(o, m) ?? o).physicalization?.history === 'scd2';
