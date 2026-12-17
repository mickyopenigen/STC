import type { OntologyDoc, OntologyOp } from '@stc/schema';
import { diag, ontologyBaseKind, uniqueId, type Diagnostic, type DocumentKind, type OpDef, type OpFamily, type Rule } from '@stc/core';

/** prefix (D59) → document section → the add op that creates it. */
export const ASSERTION_KINDS = [
  ['cpt', 'concepts', 'addConcept'],
  ['prp', 'properties', 'addProperty'],
  ['nrl', 'relations', 'addRelation'],
  ['trm', 'terms', 'addTerm'],
  ['syn', 'synonyms', 'addSynonym'],
  ['mtr', 'metrics', 'addMetric'],
  ['rul', 'rules', 'addRule'],
  ['jpt', 'joinPaths', 'addJoinPath'],
  ['exm', 'examples', 'addExample'],
] as const;

export type Section = (typeof ASSERTION_KINDS)[number][1];
export type Assertion = NonNullable<OntologyDoc[Section]>[number];
type AddOp = Extract<OntologyOp, { provenance: unknown }>;
type Def = OpDef<OntologyDoc, OntologyOp, OntologyOp>;

/** Every assertion with its section and index, in section then file order. */
export function assertions(doc: OntologyDoc): { section: Section; index: number; a: Assertion }[] {
  return ASSERTION_KINDS.flatMap(([, section]) => (doc[section] ?? []).map((a, index) => ({ section, index, a: a as Assertion })));
}

const locate = (doc: OntologyDoc, id: string) => assertions(doc).find((x) => x.a.id === id);
const notFound = (id: string): Diagnostic[] => [
  diag('OP_TARGET_NOT_FOUND', '', id, `No ontology assertion ${id}.`, `Check the ID with stc show, or add ${id} earlier in the batch.`),
];
const withSection = (doc: OntologyDoc, section: Section, f: (xs: Assertion[]) => Assertion[]): OntologyDoc => ({ ...doc, [section]: f((doc[section] ?? []) as Assertion[]) });

function addDef(prefix: string, section: Section, op: AddOp['op']): Def {
  const def: OpDef<OntologyDoc, AddOp, OntologyOp> = {
    op,
    resolve(doc, o, ctx) {
      const label = 'name' in o ? o.name : 'text' in o ? o.text : o.question;
      const id = o.id ?? uniqueId(prefix, label, new Set((doc[section] ?? []).map((a) => a.id)));
      const createdAt = o.provenance.createdAt ?? ctx.clock?.now();
      return { ...o, id, status: o.status ?? 'proposed', provenance: { ...o.provenance, ...(createdAt ? { createdAt } : {}) } } as AddOp;
    },
    validate(doc, o) {
      const i = (doc[section] ?? []).findIndex((a) => a.id === o.id);
      if (i >= 0) return [diag('OP_ID_TAKEN', `/${section}/${i}`, o.id!, `${o.id} already exists.`, `Use setStatus to change ${o.id}, or omit id to derive a new one.`)];
      if (o.provenance.createdAt) return [];
      return [diag('SCHEMA_INVALID', '/provenance/createdAt', o.id!, 'provenance.createdAt is missing and no clock was given.', 'Pass createdAt in provenance, or apply through stc, which injects the clock.')];
    },
    apply(doc, o) {
      const a: Record<string, unknown> = { ...o };
      delete a.op;
      return withSection(doc, section, (xs) => [...xs, a as unknown as Assertion]);
    },
    inverse: (_doc, o) => [{ op: 'removeAssertion', id: o.id! }],
  };
  return def as Def;
}

const setStatus: Def = {
  op: 'setStatus',
  validate: (doc, o) => (locate(doc, (o as { id: string }).id) ? [] : notFound((o as { id: string }).id)),
  apply(doc, o) {
    const { id, status } = o as Extract<OntologyOp, { op: 'setStatus' }>;
    const { section, index } = locate(doc, id)!;
    return withSection(doc, section, (xs) => xs.map((a, i) => (i === index ? { ...a, status } : a)));
  },
  inverse: (doc, o) => {
    const { id } = o as { id: string };
    return [{ op: 'setStatus', id, status: locate(doc, id)!.a.status }];
  },
};

const removeAssertion: Def = {
  op: 'removeAssertion',
  validate: (doc, o) => (locate(doc, (o as { id: string }).id) ? [] : notFound((o as { id: string }).id)),
  apply(doc, o) {
    const { section, index } = locate(doc, (o as { id: string }).id)!;
    return withSection(doc, section, (xs) => xs.filter((_, i) => i !== index));
  },
  inverse(doc, o) {
    const { section, a } = locate(doc, (o as { id: string }).id)!;
    const add = ASSERTION_KINDS.find((k) => k[1] === section)![2];
    return [{ op: add, ...a } as OntologyOp];
  },
};

const ops = Object.fromEntries([
  ...ASSERTION_KINDS.map(([prefix, section, op]) => [op, addDef(prefix, section, op)] as const),
  ['setStatus', setStatus],
  ['removeAssertion', removeAssertion],
]) as unknown as OpFamily<OntologyDoc, OntologyOp>;

const NOOSPHERE_ID = /^(cpt|prp|nrl|trm|syn|mtr|rul|jpt|exm)_/;

/** IDs are unique and refs inside the ontology resolve. Model refs are checked by `validate` (they need the model). */
const integrity: Rule<OntologyDoc> = {
  gates: ['apply', 'validate', 'check'],
  check(doc) {
    const out: Diagnostic[] = [];
    const ids = new Set<string>();
    for (const { section, index, a } of assertions(doc)) {
      const path = `/${section}/${index}`;
      if (ids.has(a.id)) out.push(diag('ID_DUPLICATE', path, a.id, `ID ${a.id} is used more than once.`, `Give this second ${a.id} a new, unused ID.`));
      ids.add(a.id);
    }
    for (const { section, index, a } of assertions(doc)) {
      const refs: [string, string][] = [];
      if ('concept' in a) refs.push(['concept', a.concept]);
      if ('term' in a) refs.push(['term', a.term]);
      if (section === 'relations' && 'from' in a) refs.push(['from', a.from], ['to', a.to]);
      const list = 'refersTo' in a ? (['refersTo', a.refersTo] as const) : 'uses' in a ? (['uses', a.uses] as const) : undefined;
      list?.[1]?.forEach((r, i) => NOOSPHERE_ID.test(r) && refs.push([`${list[0]}/${i}`, r]));
      for (const [key, ref] of refs) {
        if (!ids.has(ref)) out.push(diag('REF_DANGLING', `/${section}/${index}/${key}`, a.id, `${a.id} refers to ${ref}, which does not exist.`, `Add ${ref} first, or repoint ${a.id}.`));
      }
    }
    return out;
  },
};

/** The full Noosphere kind: core's ontology format plus the op family and integrity rule. */
export const ontologyKind: DocumentKind<OntologyDoc, OntologyOp> = { ...(ontologyBaseKind as DocumentKind<OntologyDoc, never>), ops, rules: [integrity] } as DocumentKind<
  OntologyDoc,
  OntologyOp
>;
