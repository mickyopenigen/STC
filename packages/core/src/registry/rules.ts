import type { RegistryDoc } from '@stc/schema';
import type { OpContext, Rule } from '../doc/kind.js';
import { parseRef } from '../ids/refs.js';
import { diag, type Diagnostic } from '../validate/codes.js';

/** Unique model and link IDs; links name registered models; with a view, link endpoints exist. */
export const registryRules: readonly Rule<RegistryDoc>[] = [{ gates: ['apply', 'validate', 'check'], check: checkRegistry }];

function checkRegistry(doc: RegistryDoc, ctx: OpContext): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const ids = [
    ...doc.models.map((m, i): [string, string] => [m.id, `/models/${i}/id`]),
    ...doc.links.map((l, i): [string, string] => [l.id, `/links/${i}/id`]),
  ];
  for (const [id, path] of ids) {
    if (seen.has(id)) out.push(diag('ID_DUPLICATE', path, id, `ID ${id} is used more than once.`, `Give this second ${id} a new, unused ID.`));
    seen.add(id);
  }

  const models = new Set(doc.models.map((m) => m.id));
  const missing = (modelId: string, path: string, linkId: string): boolean => {
    if (models.has(modelId)) return false;
    const drop = { title: `Remove ${linkId}`, ops: [{ op: 'removeLink', id: linkId }] };
    out.push(diag('REGISTRY_MODEL_MISSING', path, linkId, `Model ${modelId} is not registered.`, `Register ${modelId} (stc registry add ${modelId} <path>), or fix the model ID.`, [drop]));
    return true;
  };
  doc.links.forEach((l, i) => {
    for (const end of ['from', 'to'] as const) {
      const { modelId, id } = parseRef(l[end]);
      const path = `/links/${i}/${end}`;
      // The schema makes link endpoints qualified, so modelId is never null here.
      if (missing(modelId ?? '', path, l.id) || !ctx.registry) continue;
      if (!ctx.registry.resolve(l[end], modelId ?? '').ok) {
        out.push(diag('REGISTRY_LINK_UNRESOLVED', path, l.id, `${l[end]} does not resolve: model ${modelId ?? ''} has no ${id}.`, `Point ${end} at an object ${modelId ?? ''} has, or remove ${l.id} (removeLink).`, [{ title: `Remove ${l.id}`, ops: [{ op: 'removeLink', id: l.id }] }]));
      }
    }
    if (l.physicalization) missing(l.physicalization.owner, `/links/${i}/physicalization/owner`, l.id);
  });
  return out;
}
