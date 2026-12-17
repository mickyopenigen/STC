import type { ModelDoc, OntologyOp, OpProvenance } from '@stc/schema';
import { parseRef, uniqueId, type RegistryView } from '@stc/core';

// D20: the repo ontology is grown in the lower environment only.
const PROVENANCE: OpProvenance = { source: 'generated', env: 'dev' };

/**
 * The seed ops for a new `<model>.ontology.json` (SPEC §7 step 1), derived from the model and meta model: a concept
 * per object, a property per attribute, a relation per local relationship, a term per object, attribute and VVL (with
 * attribute synonyms), a rule per object rule, and a join path per relationship and registry link touching the model.
 * Everything starts `proposed`; apply the ops with `ontologyKind` and a clock. IDs are assigned here so ops can
 * refer to each other.
 */
export function seed(model: ModelDoc, view: RegistryView): OntologyOp[] {
  const taken = new Set<string>();
  const id = <P extends string>(prefix: P, name: string): `${P}_${string}` => {
    const x = uniqueId(prefix, name, taken);
    taken.add(x);
    return x;
  };
  const base = { status: 'proposed' as const, provenance: PROVENANCE };
  const desc = (d: string | undefined): { description?: string } => (d ? { description: d } : {});
  const ops: OntologyOp[] = [];
  const concepts = new Map<string, string>();

  for (const o of model.objects) {
    const cpt = id('cpt', o.name);
    concepts.set(o.id, cpt);
    ops.push({ op: 'addConcept', id: cpt, name: o.name, ...desc(o.description), object: o.id, ...base });
  }
  for (const o of model.objects) {
    for (const a of o.attributes) {
      const name = a.businessName ?? a.name;
      ops.push({ op: 'addProperty', id: id('prp', `${o.name} ${a.name}`), name, ...desc(a.description), concept: concepts.get(o.id)!, attribute: a.id, ...base });
    }
    for (const r of o.rules ?? []) ops.push({ op: 'addRule', id: id('rul', r.name), name: r.name, ...desc(r.description), object: o.id, expr: r.expr, ...base });
  }
  for (const r of model.relationships) {
    const [from, to] = [concepts.get(r.from), concepts.get(r.to)];
    if (from && to) ops.push({ op: 'addRelation', id: id('nrl', r.name), name: r.name, ...desc(r.description), from, to, relationship: r.id, ...base });
    ops.push({ op: 'addJoinPath', id: id('jpt', r.name), name: r.name, from: r.from, to: r.to, via: [r.id], ...base });
  }
  for (const l of view.doc.links) {
    const [from, to] = [parseRef(l.from), parseRef(l.to)];
    if (from.modelId !== model.model.id && to.modelId !== model.model.id) continue;
    ops.push({ op: 'addJoinPath', id: id('jpt', l.relationship), name: l.relationship, from: l.from, to: l.to, via: [l.id], ...base });
  }

  const term = (name: string, definition: string | undefined, ref: string, synonyms: readonly string[] = []): void => {
    const trm = id('trm', name);
    ops.push({ op: 'addTerm', id: trm, name, ...(definition ? { definition } : {}), refersTo: [ref], ...base });
    for (const text of synonyms) ops.push({ op: 'addSynonym', id: id('syn', text), term: trm, text, ...base });
  };
  for (const o of model.objects) {
    term(o.name, o.description, o.id);
    for (const a of o.attributes) term(a.businessName ?? a.name, a.description, a.id, a.synonyms);
  }
  for (const v of model.vvls) term(v.name, v.description, v.id);
  return ops;
}
