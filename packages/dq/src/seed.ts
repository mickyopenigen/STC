import { uniqueId, type RegistryView } from '@stc/core';
import type { DqOp, Expectation, ExpectationCheck, Expr } from '@stc/schema';
import type { ModelDoc } from '@stc/schema';
import { isScd2, rolledUpInto } from './resolve.js';

export type AddExpectationOp = Extract<DqOp, { op: 'addExpectation' }>;

/** The expectation an add op (with its id resolved) creates. */
export function withoutOp<T extends { op: string }>(op: T): Omit<T, 'op'> {
  const r: Partial<T> = { ...op };
  delete r.op;
  return r as Omit<T, 'op'>;
}
export const asExpectation = (op: AddExpectationOp): Expectation => withoutOp(op) as Expectation;

/**
 * Baseline expectations derived from the model, so nothing is typed twice (D37): per attribute not null, VVL
 * membership, range, format and unique (scoped by the attribute's applicableWhen); per object the primary key
 * (non-scd2), each cross-attribute rule, and scd2 no-overlap/no-gaps; per relationship (and registry link this
 * model owns) referential integrity. All hard (severity error), source generated, with IDs derived from the
 * immutable model IDs. Pure: same model -> same ops.
 */
export function seed(model: ModelDoc, registry?: RegistryView): AddExpectationOp[] {
  const out: AddExpectationOp[] = [];
  const taken = new Set<string>();
  const add = (slug: string, name: string, check: ExpectationCheck, applicableWhen?: Expr): void => {
    const id = uniqueId('exp', slug, taken);
    taken.add(id);
    out.push({ op: 'addExpectation', id, name, severity: 'error', source: 'generated', check, ...(applicableWhen ? { applicableWhen } : {}) });
  };
  const slug = (id: string): string => id.slice(id.indexOf('_') + 1);

  for (const o of model.objects) {
    for (const a of o.attributes) {
      const s = slug(a.id);
      const what = `${o.name}.${a.name}`;
      const aw = a.applicableWhen;
      if (a.nullable === false) add(`${s}_not_null`, `${what} is not null`, { kind: 'notNull', attr: a.id }, aw);
      if (a.vvlRef !== undefined) add(`${s}_in_vvl`, `${what} is a ${a.vvlRef} code`, { kind: 'inVvl', attr: a.id }, aw);
      if (a.min !== undefined || a.max !== undefined) {
        add(`${s}_range`, `${what} is in range`, { kind: 'range', attr: a.id, ...(a.min !== undefined ? { min: a.min } : {}), ...(a.max !== undefined ? { max: a.max } : {}) }, aw);
      }
      if (a.pattern !== undefined) add(`${s}_format`, `${what} matches its pattern`, { kind: 'format', attr: a.id, pattern: a.pattern }, aw);
      if (a.unique) add(`${s}_unique`, `${what} is unique`, { kind: 'unique', attrs: [a.id] }, aw);
    }
    const pk = o.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.id);
    // An scd2 key repeats per version; noOverlap covers it instead.
    if (pk.length && !isScd2(o, model)) add(`${slug(o.id)}_primary_key`, `${o.name} primary key is unique`, { kind: 'unique', attrs: pk as [string, ...string[]] });
    for (const r of o.rules ?? []) add(`${slug(o.id)}_${r.name}`, `${o.name}: ${r.name}`, { kind: 'rowRule', object: o.id, expr: r.expr });
    // A rolled-up subtype's versions are rows of its supertype's table, which the supertype's checks already cover.
    if (isScd2(o, model) && !rolledUpInto(o, model)) {
      add(`${slug(o.id)}_no_overlap`, `${o.name} versions do not overlap`, { kind: 'noOverlap', object: o.id });
      add(`${slug(o.id)}_no_gaps`, `${o.name} versions leave no gaps`, { kind: 'noGaps', object: o.id });
    }
  }
  for (const r of model.relationships) add(`${slug(r.id)}_referential`, `${r.name}: every reference resolves`, { kind: 'referential', relationship: r.id });
  for (const l of registry?.doc.links ?? []) {
    if (l.physicalization?.owner === model.model.id) add(`${slug(l.id)}_referential`, `${l.relationship}: every reference resolves`, { kind: 'referential', relationship: l.id });
  }
  return out;
}
