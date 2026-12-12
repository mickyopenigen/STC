/** A local id ('obj_customer') or a cross-model ref ('product:obj_account'). */
export interface ParsedRef {
  modelId: string | null;
  id: string;
}

export function parseRef(ref: string): ParsedRef {
  const k = ref.indexOf(':');
  return k < 0 ? { modelId: null, id: ref } : { modelId: ref.slice(0, k), id: ref.slice(k + 1) };
}

export function qualifyRef(modelId: string, id: string): string {
  return `${modelId}:${id}`;
}
