import type { Answer, AssertionStatus, ModelDoc, OntologyDoc, OntologyOp, Question } from '@stc/schema';
import { sha256Hex, type RegistryView } from '@stc/core';
import { assertions } from './kind.js';

export interface ValidationResult {
  id: string;
  status: AssertionStatus;
  /** Why it got that status; one line. */
  reason: string;
}

/**
 * The evidence hash of a query result: sha256 of its rows as JSON, sorted by code unit. Column names are left out
 * (aliases are the writer's choice) and so is row order (SQL without ORDER BY has none). The I/O shell hashes the
 * agent's result with this and the oracle answer is hashed the same way here, so equal data gives equal hashes.
 */
export function answerHash(answer: Answer): string {
  return sha256Hex(JSON.stringify(answer.rows.map((r) => JSON.stringify(r)).sort()));
}

const MODEL_REF = /^([a-z0-9]+(_[a-z0-9]+)*:)?(obj|att|rel|vvl|lnk)_[a-z0-9]+(_[a-z0-9]+)*$/;

/** Every model or registry ref anywhere in an assertion's fields (including inside exprs). */
function modelRefs(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') {
    if (MODEL_REF.test(v)) out.push(v);
  } else if (Array.isArray(v)) v.forEach((x) => modelRefs(x, out));
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) modelRefs(x, out);
  return out;
}

/**
 * Noosphere validation (SPEC §7 step 5, D15). Per assertion, `rejected` is a human call and stays; otherwise:
 * - contested: a model ref does not resolve, or an evidence result differs from the oracle answer;
 * - validated: every evidence item matches its oracle answer;
 * - proposed: no evidence yet, or an evidence question has no oracle answer.
 * Evidence matches a question by `canonicalQuestion` or `id`; questions without `expectedAnswer` are ignored.
 * Returns the setStatus ops that move each assertion to its new status (apply them with `ontologyKind`) and one
 * result per assertion, in file order.
 */
export function validate(
  ontology: OntologyDoc,
  model: ModelDoc,
  view: RegistryView,
  answers: readonly Question[],
): { ops: OntologyOp[]; results: ValidationResult[] } {
  const oracle = new Map<string, string>();
  for (const q of answers) {
    if (!q.expectedAnswer) continue;
    const h = answerHash(q.expectedAnswer);
    oracle.set(q.id, h);
    oracle.set(q.canonicalQuestion, h);
  }
  const ops: OntologyOp[] = [];
  const results: ValidationResult[] = [];
  for (const { a } of assertions(ontology)) {
    if (a.status === 'rejected') {
      results.push({ id: a.id, status: 'rejected', reason: 'Rejected by a reviewer; validate leaves it.' });
      continue;
    }
    const r = judge(a, model, view, oracle);
    results.push({ id: a.id, ...r });
    if (r.status !== a.status) ops.push({ op: 'setStatus', id: a.id, status: r.status });
  }
  return { ops, results };
}

function judge(
  a: ReturnType<typeof assertions>[number]['a'],
  model: ModelDoc,
  view: RegistryView,
  oracle: ReadonlyMap<string, string>,
): { status: AssertionStatus; reason: string } {
  const { provenance } = a;
  for (const ref of modelRefs({ ...a, provenance: undefined })) {
    const r = view.resolve(ref, model.model.id);
    if (!r.ok) return { status: 'contested', reason: `${ref} does not resolve in the model (${r.reason}).` };
  }
  const evidence = provenance.evidence ?? [];
  if (!evidence.length) return { status: 'proposed', reason: 'No evidence yet.' };
  for (const e of evidence) {
    const expected = oracle.get(e.question);
    if (expected !== undefined && expected !== e.resultHash) return { status: 'contested', reason: `The result for "${e.question}" differs from the oracle answer.` };
  }
  const open = evidence.find((e) => !oracle.has(e.question));
  if (open) return { status: 'proposed', reason: `No oracle answer for "${open.question}".` };
  return { status: 'validated', reason: `${evidence.length} evidence result(s) match the oracle.` };
}
