import type { ModelDoc, RegistryDoc } from '@stc/schema';
import { parseRef } from '../ids/refs.js';

export type ResolveResult =
  | { ok: true; modelId: string; entity: unknown }
  | { ok: false; reason: 'model-missing' | 'id-missing' | 'not-imported' };

/** Read-only access to every registered model. Built by the I/O shell and passed in; core never reads files. */
export interface RegistryView {
  readonly doc: RegistryDoc;
  modelIds(): readonly string[];
  /** Undefined when the model is not registered or was not loaded. */
  model(id: string): ModelDoc | undefined;
  /**
   * Resolves a local or `<modelId>:<id>` ref as seen from model `from`. VVLs of other models must be imported,
   * checked against `imports` when given (the in-flight doc), else against the registered copy of `from`.
   */
  resolve(ref: string, from: string, imports?: ModelDoc['imports']): ResolveResult;
}

export function createRegistryView(doc: RegistryDoc, models: ReadonlyMap<string, ModelDoc>): RegistryView {
  const model = (id: string): ModelDoc | undefined => (doc.models.some((m) => m.id === id) ? models.get(id) : undefined);
  return {
    doc,
    modelIds: () => doc.models.map((m) => m.id),
    model,
    resolve(ref, from, imports = model(from)?.imports) {
      const parsed = parseRef(ref);
      const modelId = parsed.modelId ?? from;
      const m = model(modelId);
      if (!m) return { ok: false, reason: 'model-missing' };
      const entity = find(m, doc, parsed.id);
      if (entity === undefined) return { ok: false, reason: 'id-missing' };
      const imported = (imp: ModelDoc['imports'][number]): boolean => imp.model === modelId && imp.vvls.includes(parsed.id);
      if (parsed.id.startsWith('vvl_') && modelId !== from && !imports?.some(imported)) {
        return { ok: false, reason: 'not-imported' };
      }
      return { ok: true, modelId, entity };
    },
  };
}

function find(m: ModelDoc, reg: RegistryDoc, id: string): unknown {
  const byId = <T extends { id: string }>(xs: readonly T[]): T | undefined => xs.find((x) => x.id === id);
  switch (id.slice(0, id.indexOf('_'))) {
    case 'obj':
      return byId(m.objects);
    case 'att':
      return byId(m.objects.flatMap((o) => o.attributes));
    case 'rel':
      return byId(m.relationships);
    case 'vvl':
      return byId(m.vvls);
    case 'dgm':
      return byId(m.diagrams);
    case 'tbl':
      return byId(m.physical);
    case 'col':
      return byId(m.physical.flatMap((t) => t.columns ?? []));
    case 'lnk':
      return byId(reg.links);
    default:
      return undefined;
  }
}
