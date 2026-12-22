import { diag, parseRef, type Diagnostic, type RegistryView } from '@stc/core';
import type { Attribute, DqDoc, Expectation, Expr, ModelDoc, ModelObject, Operand, Scenario } from '@stc/schema';
import { findAttr, findObject, isScd2, vvlOf, type Scope } from './resolve.js';
import { asExpectation, seed } from './seed.js';

/**
 * Everything that blocks generation, before any is attempted (D37): IDs, references (attributes, objects,
 * relationships, scenarios, VVL codes), check shapes (DQ_CHECK_INVALID), and scenarios no row can match
 * (DQ_SCENARIO_UNSATISFIABLE, naming the blocking rule).
 */
export function checkSatisfiable(model: ModelDoc, dq: DqDoc, registry?: RegistryView): Diagnostic[] {
  const s: Scope = { model, registry };
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  [...dq.expectations.map((e, i) => [e.id, `/expectations/${i}/id`]), ...dq.scenarios.map((x, i) => [x.id, `/scenarios/${i}/id`])].forEach(([id, path]) => {
    if (seen.has(id!)) out.push(diag('ID_DUPLICATE', path!, id!, `ID ${id} is used more than once.`, `Give this second ${id} a new, unused ID.`));
    seen.add(id!);
  });
  dq.expectations.forEach((e, i) => checkExpectation(e, `/expectations/${i}`, s, out));
  const scenarioIds = new Set(dq.scenarios.map((x) => x.id));
  dq.scenarios.forEach((x, i) => {
    const at = `/scenarios/${i}`;
    const obj = ref(x.object, `${at}/object`, x.id, s, out, () => findObject(x.object, s)?.object);
    if (obj) expr(x.predicate, `${at}/predicate`, x.id, obj, s, out);
    x.dependsOn?.forEach((d, k) => {
      if (!scenarioIds.has(d)) out.push(diag('REF_DANGLING', `${at}/dependsOn/${k}`, x.id, `${d} is not a scenario in this file.`, 'Point dependsOn at a scenario that exists, or remove it.'));
    });
  });
  // Satisfiability only on reference-clean input, so every attribute it reasons about resolves.
  if (out.some((d) => d.severity === 'error')) return out;
  const hard: Blocker[] = [
    ...dq.expectations.filter((e) => e.severity === 'error').map((e) => ({ label: `expectation ${e.id} (${e.check.kind})`, e })),
    ...seed(model, registry).map(asExpectation).map((e) => ({ label: `the model (${e.name})`, e })),
  ];
  dq.scenarios.forEach((x, i) => unsatisfiable(x, `/scenarios/${i}`, hard, s, out));
  return out;
}

// ── references and check shapes ─────────────────────────────────────────────

/** Resolves `r` with `find`; reports REF_DANGLING (local), REF_CROSS_UNCHECKED (no registry) or REF_CROSS_UNRESOLVED. */
function ref<T>(r: string, path: string, owner: string, s: Scope, out: Diagnostic[], find: () => T | undefined): T | undefined {
  const found = find();
  if (found !== undefined) return found;
  const { modelId } = parseRef(r);
  if (modelId === null || modelId === s.model.model.id) {
    out.push(diag('REF_DANGLING', path, owner, `${r} does not exist in model ${s.model.model.id}.`, 'Point it at an ID that exists in the model, or remove the reference.'));
  } else if (!s.registry) {
    out.push(diag('REF_CROSS_UNCHECKED', path, owner, `${r} was not checked: no registry was given.`, `Run with --registry to check ${r}.`));
  } else {
    out.push(diag('REF_CROSS_UNRESOLVED', path, owner, `${r} does not resolve in the registry.`, `Point it at an element model ${modelId} has.`));
  }
  return undefined;
}

const invalid = (out: Diagnostic[], path: string, owner: string, message: string, hint: string): void => {
  out.push(diag('DQ_CHECK_INVALID', path, owner, message, hint));
};

/** An attribute ref that must belong to `obj` (when given). */
function attrOn(r: string, path: string, owner: string, obj: ModelObject | undefined, s: Scope, out: Diagnostic[]): ReturnType<typeof findAttr> {
  const a = ref(r, path, owner, s, out, () => findAttr(r, s));
  if (a && obj && a.object !== obj) invalid(out, path, owner, `${r} is an attribute of ${a.object.id}, not of ${obj.id}.`, `Use an attribute of ${obj.id}.`);
  return a;
}

/** Attribute refs on `obj`, and VVL codes compared with VVL-backed attributes. */
function expr(e: Expr, path: string, owner: string, obj: ModelObject | undefined, s: Scope, out: Diagnostic[]): void {
  const operand = (o: Operand, p: string): ReturnType<typeof findAttr> => ('attr' in o ? attrOn(o.attr, `${p}/attr`, owner, obj, s, out) : undefined);
  const codes = (a: ReturnType<typeof findAttr>, values: readonly unknown[], at: (k: number) => string): void => {
    const vvl = a && vvlOf(a.attr, a.model, s);
    values.forEach((v, k) => {
      if (vvl && !vvl.values.some((x) => x.code === v)) {
        out.push(diag('VVL_CODE_UNKNOWN', at(k), owner, `${JSON.stringify(v)} is not a code of ${vvl.id}.`, `Use a code of ${vvl.id}, or add ${JSON.stringify(v)} to it (addVvlValue).`));
      }
    });
  };
  switch (e.op) {
    case 'and':
    case 'or':
      return e.args.forEach((x, k) => expr(x, `${path}/args/${k}`, owner, obj, s, out));
    case 'not':
      return expr(e.arg, `${path}/arg`, owner, obj, s, out);
    case 'isNull':
      operand(e.arg, `${path}/arg`);
      return;
    case 'in':
      return codes(operand(e.left, `${path}/left`), e.values, (k) => `${path}/values/${k}`);
    default: {
      const l = operand(e.left, `${path}/left`);
      const r = operand(e.right, `${path}/right`);
      if ('value' in e.right) codes(l, [e.right.value], () => `${path}/right/value`);
      if ('value' in e.left) codes(r, [e.left.value], () => `${path}/left/value`);
    }
  }
}

function checkExpectation(e: Expectation, at: string, s: Scope, out: Diagnostic[]): void {
  const c = e.check;
  const p = `${at}/check`;
  const object = (r: string): ModelObject | undefined => ref(r, `${p}/object`, e.id, s, out, () => findObject(r, s)?.object);
  let obj: ModelObject | undefined;
  switch (c.kind) {
    case 'notNull':
    case 'range':
    case 'format':
    case 'inVvl': {
      const a = attrOn(c.attr, `${p}/attr`, e.id, undefined, s, out);
      obj = a?.object;
      if (a && c.kind === 'inVvl' && a.attr.vvlRef === undefined) invalid(out, `${p}/attr`, e.id, `${c.attr} has no code list, so inVvl cannot check it.`, `Assign a code list to ${c.attr}, or use another check kind.`);
      if (c.kind === 'format' && !isRegExp(c.pattern)) invalid(out, `${p}/pattern`, e.id, `${JSON.stringify(c.pattern)} is not a valid regular expression.`, 'Fix the pattern (ECMAScript syntax).');
      break;
    }
    case 'unique':
      obj = attrOn(c.attrs[0]!, `${p}/attrs/0`, e.id, undefined, s, out)?.object;
      c.attrs.slice(1).forEach((r, k) => attrOn(r, `${p}/attrs/${k + 1}`, e.id, obj, s, out));
      break;
    case 'rowRule':
      obj = object(c.object);
      if (obj) expr(c.expr, `${p}/expr`, e.id, obj, s, out);
      break;
    case 'rowCount':
      obj = object(c.object);
      break;
    case 'aggregate':
      obj = object(c.object);
      if (!obj) break;
      if (c.measure !== undefined) attrOn(c.measure, `${p}/measure`, e.id, obj, s, out);
      else if (c.aggregation !== 'count') invalid(out, p, e.id, `${c.aggregation} needs a measure.`, 'Add a measure attribute, or use aggregation count.');
      c.groupBy?.forEach((g, k) => attrOn(g, `${p}/groupBy/${k}`, e.id, obj, s, out));
      if (c.filter) expr(c.filter, `${p}/filter`, e.id, obj, s, out);
      break;
    case 'noOverlap':
    case 'noGaps':
      obj = object(c.object);
      if (obj && !isScd2(obj, findObject(c.object, s)!.model)) invalid(out, `${p}/object`, e.id, `${c.object} does not keep history (scd2), so it has no validity intervals.`, `Use ${c.kind} only on an object with history (scd2).`);
      break;
    case 'referential': {
      const { modelId, id } = parseRef(c.relationship);
      const found = id.startsWith('lnk_') ? s.registry?.doc.links.find((l) => l.id === id) : (modelId === null ? s.model : s.registry?.model(modelId))?.relationships.find((r) => r.id === id);
      if (!found && id.startsWith('lnk_') && !s.registry) out.push(diag('REF_CROSS_UNCHECKED', `${p}/relationship`, e.id, `${c.relationship} was not checked: no registry was given.`, `Run with --registry to check ${c.relationship}.`));
      else if (!found) ref(c.relationship, `${p}/relationship`, e.id, s, out, () => undefined);
      break;
    }
  }
  if (e.applicableWhen && obj) expr(e.applicableWhen, `${at}/applicableWhen`, e.id, obj, s, out);
}

function isRegExp(p: string): boolean {
  try {
    new RegExp(p);
    return true;
  } catch {
    return false;
  }
}

// ── satisfiability ──────────────────────────────────────────────────────────
// Sound, not complete: it reports only contradictions it can prove over the restricted Expr subset (conjunctions of
// comparisons, in, isNull, and negations of those) and treats anything else (or, mixed-type values) as satisfiable.
// Cogitator fails loudly on what is left (ARCHITECTURE risk 4).

type Val = string | number | boolean;
interface Bound {
  v: Val;
  strict: boolean;
}
/** What a non-null value of one attribute may be, and whether it must or must not be null. */
interface Dom {
  notNull: boolean;
  isNull: boolean;
  set?: Val[];
  lo?: Bound;
  hi?: Bound;
  ne: Val[];
  patterns: RegExp[];
}
type Cmp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';
interface Rel {
  l: Attribute;
  op: Cmp;
  r: Attribute;
}
interface State {
  doms: Map<Attribute, Dom>;
  rels: Rel[];
}

const NEG: Record<Cmp, Cmp> = { eq: 'ne', ne: 'eq', lt: 'ge', le: 'gt', gt: 'le', ge: 'lt' };
const FLIP: Record<Cmp, Cmp> = { eq: 'eq', ne: 'ne', lt: 'gt', le: 'ge', gt: 'lt', ge: 'le' };
const sameType = (a: Val, b: Val): boolean => typeof a === typeof b;

function dom(st: State, a: Attribute): Dom {
  let d = st.doms.get(a);
  if (!d) st.doms.set(a, (d = { notNull: false, isNull: false, ne: [], patterns: [] }));
  return d;
}

function clone(st: State): State {
  return { doms: new Map([...st.doms].map(([a, d]) => [a, { ...d, ne: [...d.ne], patterns: [...d.patterns] }])), rels: [...st.rels] };
}

/** Adds `x <op> v` to d's non-null space; a bound of another type than the current one is ignored (no proof either way). */
function bound(d: Dom, op: Cmp, v: Val): void {
  if (op === 'eq') d.set = (d.set ?? [v]).filter((x) => x === v);
  else if (op === 'ne') d.ne.push(v);
  else if (op === 'lt' || op === 'le') {
    const b = { v, strict: op === 'lt' };
    if (!d.hi) d.hi = b;
    else if (sameType(d.hi.v, v) && (v < d.hi.v || (v === d.hi.v && b.strict))) d.hi = b;
  } else {
    const b = { v, strict: op === 'gt' };
    if (!d.lo) d.lo = b;
    else if (sameType(d.lo.v, v) && (v > d.lo.v || (v === d.lo.v && b.strict))) d.lo = b;
  }
}

/**
 * Adds `e` as a row constraint: `mustBeTrue` for a scenario predicate (the row matches), otherwise "not FALSE",
 * which is how a hard expectation passes under SQL three-valued logic (a NULL operand passes a row rule).
 */
function add(st: State, e: Expr, mustBeTrue: boolean, attr: (o: Operand) => Attribute | undefined, negated = false): void {
  switch (e.op) {
    case 'and':
      if (!negated) e.args.forEach((x) => add(st, x, mustBeTrue, attr));
      return;
    case 'or':
      // NOT (a OR b) holds iff NOT a and NOT b hold; a plain OR is not analysed.
      if (negated) e.args.forEach((x) => add(st, x, mustBeTrue, attr, true));
      return;
    case 'not':
      return add(st, e.arg, mustBeTrue, attr, !negated);
    case 'isNull': {
      const a = attr(e.arg);
      if (a) dom(st, a)[negated ? 'notNull' : 'isNull'] = true;
      return;
    }
    case 'in': {
      const a = attr(e.left);
      if (!a) return;
      const d = dom(st, a);
      if (mustBeTrue) d.notNull = true;
      if (negated) d.ne.push(...e.values);
      else d.set = (d.set ?? [...e.values]).filter((x) => (e.values as Val[]).includes(x));
      return;
    }
    default: {
      const op = negated ? NEG[e.op] : e.op;
      const l = attr(e.left);
      const r = attr(e.right);
      if (l && r) {
        st.rels.push({ l, op, r });
        if (mustBeTrue) dom(st, l).notNull = dom(st, r).notNull = true;
        return;
      }
      const [a, v, o] = l && 'value' in e.right ? [l, e.right.value, op] : r && 'value' in e.left ? [r, e.left.value, FLIP[op]] : [];
      if (!a) return;
      const d = dom(st, a);
      if (mustBeTrue) d.notNull = true;
      bound(d, o!, v!);
    }
  }
}

const above = (v: Val, b: Bound): boolean => !sameType(v, b.v) || v > b.v || (v === b.v && !b.strict);
const below = (v: Val, b: Bound): boolean => !sameType(v, b.v) || v < b.v || (v === b.v && !b.strict);
const allowed = (d: Dom, v: Val): boolean =>
  (!d.lo || above(v, d.lo)) && (!d.hi || below(v, d.hi)) && !d.ne.includes(v) && d.patterns.every((p) => typeof v !== 'string' || p.test(v));

/** The non-null space is provably empty. */
function empty(d: Dom): boolean {
  if (d.set) return !d.set.some((v) => allowed(d, v));
  if (!d.lo || !d.hi || !sameType(d.lo.v, d.hi.v)) return false;
  return d.lo.v > d.hi.v || (d.lo.v === d.hi.v && (d.lo.strict || d.hi.strict || d.ne.includes(d.lo.v)));
}

/** Lowest and highest non-null value, when known and of one type. */
function range(d: Dom): { lo?: Bound; hi?: Bound } {
  const vs = d.set?.filter((v) => allowed(d, v));
  if (!vs?.length) return { lo: d.lo, hi: d.hi };
  if (!vs.every((v) => sameType(v, vs[0]!))) return {};
  const sorted = [...vs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { lo: { v: sorted[0]!, strict: false }, hi: { v: sorted[sorted.length - 1]!, strict: false } };
}

/** `a <op> b` cannot hold for any a in A, b in B (both non-null). */
function impossible(A: { lo?: Bound; hi?: Bound }, op: Cmp, B: { lo?: Bound; hi?: Bound }): boolean {
  const below = (x?: Bound, y?: Bound, orEqual = false): boolean =>
    // every value of the side bounded above by x is <= (or <) every value bounded below by y
    !!x && !!y && sameType(x.v, y.v) && (x.v < y.v || (x.v === y.v && (orEqual || x.strict || y.strict)));
  switch (op) {
    case 'gt':
      return below(A.hi, B.lo, true);
    case 'ge':
      return below(A.hi, B.lo);
    case 'lt':
      return below(B.hi, A.lo, true);
    case 'le':
      return below(B.hi, A.lo);
    case 'eq':
      return below(A.hi, B.lo) || below(B.hi, A.lo);
    default:
      return false;
  }
}

function contradicts(st: State): boolean {
  for (const d of st.doms.values()) if (d.notNull && (d.isNull || empty(d))) return true;
  return st.rels.some(({ l, op, r }) => {
    const dl = st.doms.get(l);
    const dr = st.doms.get(r);
    return !!dl?.notNull && !!dr?.notNull && impossible(range(dl), op, range(dr));
  });
}

/** The state proves `e` TRUE for every row (used to decide whether an applicableWhen scopes the scenario's rows). */
function entails(st: State, e: Expr, attr: (o: Operand) => Attribute | undefined): boolean {
  switch (e.op) {
    case 'and':
      return e.args.every((x) => entails(st, x, attr));
    case 'or':
      return e.args.some((x) => entails(st, x, attr));
    case 'not': {
      if (e.arg.op !== 'isNull') return false;
      const a = attr(e.arg.arg);
      return !!a && !!st.doms.get(a)?.notNull;
    }
    case 'isNull': {
      const a = attr(e.arg);
      return !!a && !!st.doms.get(a)?.isNull;
    }
    case 'in': {
      const a = attr(e.left);
      const d = a && st.doms.get(a);
      return !!d?.notNull && !!d.set && d.set.filter((v) => allowed(d, v)).every((v) => (e.values as Val[]).includes(v));
    }
    default: {
      const l = attr(e.left);
      const d = l && st.doms.get(l);
      if (!d?.notNull || !('value' in e.right)) return false;
      const v = e.right.value;
      if (e.op === 'eq') return !!d.set && d.set.filter((x) => allowed(d, x)).every((x) => x === v);
      // e holds for every value iff its negation is impossible.
      return impossible(range(d), NEG[e.op], { lo: { v, strict: false }, hi: { v, strict: false } });
    }
  }
}

interface Blocker {
  label: string;
  e: Expectation;
}

/** Adds the scenario predicate, then each applicable hard rule in turn; the first that makes the state contradictory blocks. */
function unsatisfiable(x: Scenario, at: string, hard: readonly Blocker[], s: Scope, out: Diagnostic[]): void {
  const obj = findObject(x.object, s)?.object;
  if (!obj) return;
  const attr = (o: Operand): Attribute | undefined => ('attr' in o ? findAttr(o.attr, s)?.attr : undefined);
  const onObj = (r: string): boolean => findAttr(r, s)?.object === obj;
  const report = (path: string, why: string): void => {
    const hint = 'Relax the blocking rule, change the scenario predicate, or make the scenario kind violation if its rows are meant to break the rule.';
    out.push(diag('DQ_SCENARIO_UNSATISFIABLE', path, x.id, `No row can match ${x.id}: ${why}.`, hint));
  };

  let st: State = { doms: new Map(), rels: [] };
  add(st, x.predicate, true, attr);
  if (contradicts(st)) return report(`${at}/predicate`, 'its predicate contradicts itself');
  // Violation rows break rules on purpose; only their own predicate must be consistent.
  if (x.kind === 'violation') return;

  for (const { label, e } of hard) {
    if (e.applicableWhen && !entails(st, e.applicableWhen, attr)) continue;
    const next = clone(st);
    const c = e.check;
    let coverage = false;
    switch (c.kind) {
      case 'notNull':
        if (!onObj(c.attr)) continue;
        dom(next, findAttr(c.attr, s)!.attr).notNull = true;
        break;
      case 'inVvl': {
        const a = findAttr(c.attr, s);
        const vvl = a && a.object === obj ? vvlOf(a.attr, a.model, s) : undefined;
        if (!vvl) continue;
        const codes = vvl.values.filter((v) => v.status !== 'deprecated').map((v) => v.code);
        const d = dom(next, a!.attr);
        d.set = (d.set ?? codes).filter((v) => (codes as Val[]).includes(v));
        break;
      }
      case 'range': {
        if (!onObj(c.attr)) continue;
        const d = dom(next, findAttr(c.attr, s)!.attr);
        if (c.min !== undefined) bound(d, 'ge', c.min);
        if (c.max !== undefined) bound(d, 'le', c.max);
        break;
      }
      case 'format':
        if (!onObj(c.attr)) continue;
        dom(next, findAttr(c.attr, s)!.attr).patterns.push(new RegExp(`^(?:${c.pattern})$`));
        break;
      case 'rowRule':
        if (findObject(c.object, s)?.object !== obj) continue;
        add(next, c.expr, false, attr);
        break;
      case 'unique': {
        if (!c.attrs.every(onObj) || (x.coverage.minRows ?? 0) < 2) continue;
        // Every row of the scenario has the same, non-null key: at most one row.
        const pinned = c.attrs.every((r) => {
          const d = next.doms.get(findAttr(r, s)!.attr);
          return !!d?.notNull && d.set?.filter((v) => allowed(d, v)).length === 1;
        });
        if (!pinned) continue;
        coverage = true;
        break;
      }
      case 'rowCount':
        if (findObject(c.object, s)?.object !== obj || c.max === undefined || (x.coverage.minRows ?? 0) <= c.max) continue;
        coverage = true;
        break;
      default:
        continue;
    }
    if (coverage) return report(`${at}/coverage`, `its coverage target of ${x.coverage.minRows} rows exceeds what ${label} allows`);
    if (contradicts(next)) return report(`${at}/predicate`, `its predicate contradicts ${label}`);
    st = next;
  }
}
