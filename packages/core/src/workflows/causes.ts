// What caused what among a model's diagnostics (#313), for UIs that show the cause first and fold the rest under it.
// It only arranges them: `stc validate` and VS Code's Problems panel still list every diagnostic as it is.
import type { ModelDoc, ModelObject } from '@stc/schema';
import { blockedHint, noKeyMessage, surrogateKeyFix } from '../physicalize/engine.js';
import { physicalName } from '../physicalize/naming.js';
import { patternOf, rootOf } from '../physicalize/patterns/subtype.js';
import { diag, type Diagnostic, type Fix } from '../validate/codes.js';

export interface Problem {
  /** What to fix. For a key that only relationships report as missing, a diagnostic at the object that lacks it. */
  cause: Diagnostic;
  /** The diagnostics that go away with the cause, in their own order. */
  followOns: Diagnostic[];
  /** The cause's fixes. A missing key gets "Make X the key" first, when the choice is clear (clearKey). */
  fixes: Fix[];
  /** The cause is that its object has no key. */
  missingKey?: true;
  /** For a missing key whose choice is not clear: one fix per attribute, titled by its name. */
  keyChoices?: Fix[];
}

/** The object that has to get the key for `o`'s table: the root of the kind tree when that stores its kinds (D70). */
const keyOwner = (doc: ModelDoc, o: ModelObject): ModelObject => {
  const root = rootOf(o, doc.objects);
  return patternOf(root, doc.objects).startsWith('subtype.') ? root : o;
};

/** The object whose missing key `d` is about, and whether `d` says so at the object itself or at a relationship to it. */
function missingKey(doc: ModelDoc, d: Diagnostic): { object: ModelObject; own: boolean } | undefined {
  const at = doc.objects.find((o) => o.id === d.objectId);
  if (at) {
    const own = d.code === 'TABLE_NO_PRIMARY_KEY' || (d.code === 'PHYS_PARAM_INVALID' && (d.path === `/objects/${doc.objects.indexOf(at)}` || d.path.endsWith('/surrogateKey/strategy')));
    return own ? { object: at, own } : undefined;
  }
  const rel = d.code === 'PHYS_PARAM_INVALID' ? doc.relationships.find((r) => r.id === d.objectId) : undefined;
  const end = rel && [rel.from, rel.to].find((id) => d.message === noKeyMessage(rel.id, id));
  const object = doc.objects.find((o) => o.id === end);
  return object && { object: keyOwner(doc, object), own: false };
}

const keyFix = (o: ModelObject, ids: readonly string[], title: string): Fix => ({
  title,
  // A key cannot be empty, so an attribute marked as nullable stops being so.
  ops: o.attributes.filter((a) => ids.includes(a.id)).map((a) => ({ op: 'updateAttribute', id: a.id, set: { keyRole: 'primary' }, ...(a.nullable ? { unset: ['nullable'] } : {}) })),
  physicalize: true,
});

/**
 * The attributes that are the key beyond doubt: those that are the primary key of the stored table (the key was just
 * unset, and the tables still have it), else the only one marked as an alternate key or unique, unless it may be empty.
 */
function clearKey(doc: ModelDoc, o: ModelObject): string[] {
  const table = doc.physical.find((t) => t.realizes[0] === o.id);
  // The start of a version is not part of what identifies the object.
  const stored = (table?.primaryKey ?? []).map((id) => table!.columns.find((c) => c.id === id)).filter((c) => c?.role !== 'validFrom').map((c) => c?.realizes);
  const own = stored.filter((id): id is string => o.attributes.some((a) => a.id === id));
  if (own.length && own.length === stored.length) return own;
  const marked = o.attributes.filter((a) => a.keyRole === 'alternate' || a.unique);
  return marked.length === 1 && !marked[0]!.nullable ? [marked[0]!.id] : [];
}

function keyFixes(doc: ModelDoc, o: ModelObject, cause: Diagnostic): Pick<Problem, 'fixes' | 'missingKey' | 'keyChoices'> {
  const ids = clearKey(doc, o);
  const names = o.attributes.filter((a) => ids.includes(a.id)).map((a) => a.name);
  // A table per kind with history links its kinds by the key itself (D68), so there a surrogate key is no remedy.
  const linksByKey = o.physicalization?.history !== undefined && patternOf(o, doc.objects) === 'subtype.split';
  const surrogate = cause.code === 'TABLE_NO_PRIMARY_KEY'
    ? (cause.fixes ?? []).filter((f) => f.ops.some((op) => (op as { op?: string }).op === 'setPhysicalization'))
    : linksByKey ? [] : surrogateKeyFix(doc, o, o.attributes.map((a) => physicalName(a.name, doc.settings.namingStandard)));
  return {
    missingKey: true,
    fixes: [...(ids.length ? [keyFix(o, ids, `Make ${names.join(' and ')} the key of ${o.name}`)] : []), ...surrogate],
    ...(ids.length || !o.attributes.length ? {} : { keyChoices: o.attributes.map((a) => keyFix(o, [a.id], a.name)) }),
  };
}

/**
 * The problems behind `diagnostics`, in the order of their first diagnostic; every diagnostic is in exactly one.
 * - One object without a key: what its relationships, its kinds and its history report about that is one problem.
 *   An object without attributes is reported as that, since it needs an attribute first.
 * - While an error stops the tables from being generated, the out-of-date tables follow from it.
 */
export function problemsOf(doc: ModelDoc, diagnostics: readonly Diagnostic[]): Problem[] {
  const out: Problem[] = [];
  const keyless = new Map<string, Problem>();
  const blocked: Diagnostic[] = [];
  const blockers = new Map(diagnostics.filter((d) => d.severity === 'error').map((d) => [blockedHint(d), d]));
  const holds = new Map<Diagnostic, Problem>();
  for (const d of diagnostics) {
    const missing = missingKey(doc, d);
    let p = missing && keyless.get(missing.object.id);
    if (missing && !p) {
      const { object, own } = missing;
      const empty = diagnostics.find((x) => x.code === 'TABLE_NO_COLUMNS' && x.objectId === object.id);
      const cause = empty ?? (own ? d : diagnostics.find((x) => missingKey(doc, x)?.own && x.objectId === object.id)) ??
        diag('PHYS_PARAM_INVALID', `/objects/${doc.objects.indexOf(object)}`, object.id, `${object.name} has no key, so relationships cannot point to it.`, `Set Key to Primary on the attribute that identifies one ${object.name}, or give ${object.name} a surrogate key.`);
      p = holds.get(cause);
      if (!p) out.push((p = { cause, followOns: [], ...(empty ? { fixes: empty.fixes ?? [] } : keyFixes(doc, object, cause)) }));
      keyless.set(object.id, p);
      holds.set(cause, p);
    }
    p ??= holds.get(d);
    if (p) {
      if (p.cause !== d) p.followOns.push(d);
    } else if ((d.code === 'PHYSICAL_DRIFT' || d.code === 'PHYSICAL_ENGINE_VERSION') && blockers.has(d.hint ?? '')) {
      blocked.push(d);
    } else {
      p = { cause: d, followOns: [], fixes: d.fixes ?? [] };
      out.push(p);
    }
    if (p) holds.set(d, p);
  }
  for (const d of blocked) holds.get(blockers.get(d.hint!)!)!.followOns.push(d);
  return out;
}
