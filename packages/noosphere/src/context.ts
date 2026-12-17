import type { DqDoc, OntologyDoc } from '@stc/schema';
import { parseRef, type RegistryView } from '@stc/core';
import { ASSERTION_KINDS } from './kind.js';

export interface ContextInput {
  registry: RegistryView;
  /** Per model id. */
  ontologies?: ReadonlyMap<string, OntologyDoc>;
  /** Per model id. */
  dq?: ReadonlyMap<string, DqDoc>;
}

export interface ContextItem {
  /** `<modelId>:<id>`; registry links have no model prefix. */
  ref: string;
  kind: string;
  /** Question-word matches plus what matching items pass on to the entities they name; 0 = included as related. */
  score: number;
  entity: unknown;
}

export interface Context {
  question: string | null;
  /** Rough size of `items`: JSON characters / 4. */
  tokens: number;
  /** True when maxTokens cut ranked items off. */
  truncated: boolean;
  items: ContextItem[];
}

// Rank tie-break, and the order of the whole registry when there is no question.
const KINDS = ['object', 'attribute', 'vvl', 'relationship', 'link', ...ASSERTION_KINDS.map(([, , op]) => kindOf(op)), 'expectation', 'scenario'];
const REF = /^([a-z0-9]+(_[a-z0-9]+)*:)?(obj|att|rel|vvl|lnk|cpt|prp|nrl|trm|syn|mtr|rul|jpt|exm|exp|scn)_[a-z0-9]+(_[a-z0-9]+)*$/;

interface Candidate extends ContextItem {
  labels: string[];
  refs: string[];
}

/**
 * An LLM-ready slice of the registry for `question` (P2 §5, ARCHITECTURE Decision 13). Items whose name, business
 * name, synonyms or synonym text share a word with the question score one per shared word, and pass their score on
 * to the entities they name (a term to what it refers to, an attribute to its object and VVL). Items that name a
 * scored item follow as related (score 0): DQ expectations and scenarios, rules, metrics, join paths. Rejected
 * Noosphere assertions are left out. No question = everything. Order: score, kind, ref (code unit). No vector search.
 */
export function buildContext(input: ContextInput, opts: { question?: string; maxTokens?: number } = {}): Context {
  const all = candidates(input);
  const question = opts.question ?? null;
  let ranked = all;
  if (question !== null) {
    const words = new Set(tokens(question));
    for (const c of all) c.score = c.labels.reduce((n, l) => n + tokens(l).filter((w) => words.has(w)).length, 0);
    const byRef = new Map(all.map((c) => [c.ref, c]));
    const direct = all.filter((c) => c.score > 0).map((c) => [c, c.score] as const);
    for (const [c, s] of direct) for (const r of c.refs) if (byRef.has(r)) byRef.get(r)!.score += s;
    const scored = new Set(all.filter((c) => c.score > 0).map((c) => c.ref));
    ranked = all.filter((c) => c.score > 0 || c.refs.some((r) => scored.has(r)));
  }
  ranked.sort((a, b) => b.score - a.score || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));

  const items: ContextItem[] = [];
  let used = 0;
  for (const { ref, kind, score, entity } of ranked) {
    const item = { ref, kind, score, entity };
    const size = Math.ceil(JSON.stringify(item).length / 4);
    if (opts.maxTokens !== undefined && used + size > opts.maxTokens) break;
    used += size;
    items.push(item);
  }
  return { question, tokens: used, truncated: items.length < ranked.length, items };
}

/** addJoinPath -> joinPath. */
function kindOf(op: string): string {
  return op[3]!.toLowerCase() + op.slice(4);
}

/** Lowercase words; a trailing plural "s" is dropped. shortcut: no stemming beyond that, add when ranking misses. */
function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/** Model-local refs in `v` qualified with `modelId`; registry links stay bare. */
function refsIn(v: unknown, modelId: string, out: string[] = []): string[] {
  if (typeof v === 'string') {
    if (REF.test(v)) out.push(v.startsWith('lnk_') || parseRef(v).modelId !== null ? v : `${modelId}:${v}`);
  } else if (Array.isArray(v)) v.forEach((x) => refsIn(x, modelId, out));
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) refsIn(x, modelId, out);
  return out;
}

function labelsOf(e: Record<string, unknown>): string[] {
  return [e.name, e.businessName, e.text, ...(Array.isArray(e.synonyms) ? e.synonyms : [])].filter((x): x is string => typeof x === 'string');
}

function candidates({ registry, ontologies, dq }: ContextInput): Candidate[] {
  const out: Candidate[] = [];
  const add = (modelId: string | null, kind: string, e: { id: string }, entity: unknown, refs: string[]): void => {
    const ref = modelId === null ? e.id : `${modelId}:${e.id}`;
    out.push({ ref, kind, score: 0, entity, labels: labelsOf(e as unknown as Record<string, unknown>), refs: refs.filter((r) => r !== ref) });
  };
  for (const l of registry.doc.links) add(null, 'link', l, l, [l.from, l.to]);
  for (const modelId of registry.modelIds()) {
    const m = registry.model(modelId);
    if (m) {
      for (const v of m.vvls) add(modelId, 'vvl', v, v, []);
      for (const o of m.objects) {
        const obj = { ...o, attributes: undefined, physicalization: undefined };
        add(modelId, 'object', o, obj, refsIn(obj, modelId));
        for (const a of o.attributes) add(modelId, 'attribute', a, { ...a, object: o.id }, [`${modelId}:${o.id}`, ...refsIn(a, modelId)]);
      }
      for (const r of m.relationships) {
        const rel = { ...r, physicalization: undefined };
        add(modelId, 'relationship', r, rel, refsIn(rel, modelId));
      }
    }
    const ont = ontologies?.get(modelId);
    for (const [, section, op] of ASSERTION_KINDS) {
      for (const a of ont?.[section] ?? []) if (a.status !== 'rejected') add(modelId, kindOf(op), a, a, refsIn({ ...a, id: undefined }, modelId));
    }
    // A term also matches by its synonyms, so a synonym hit reaches what the term refers to.
    for (const s of ont?.synonyms ?? []) out.find((c) => c.ref === `${modelId}:${s.term}`)?.labels.push(s.text);
    const d = dq?.get(modelId);
    for (const e of d?.expectations ?? []) add(modelId, 'expectation', e, e, refsIn({ ...e, id: undefined }, modelId));
    for (const s of d?.scenarios ?? []) add(modelId, 'scenario', s, s, refsIn({ ...s, id: undefined }, modelId));
  }
  return out;
}
