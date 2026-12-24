import { diag, type Diagnostic } from '@stc/core';
import type { ModelDoc, PhysicalObject } from '@stc/schema';

/** A column, or a whole table when `column` is absent, under the name it has when the team fills. */
export interface Spot {
  table: string;
  column?: string;
}
/** What the team must do between (or around) the two alter files, because STC writes no data itself (D69). */
export interface Fill {
  /** New NOT NULL columns. */
  columns: { table: string; column: string }[];
  /** Columns and new tables that take over from what contract drops, nullable or not. `existing`: the column is not new, so it already holds values. */
  replacements: (Spot & { existing?: true; replaces: Spot[] })[];
  /** Existing columns that become NOT NULL. */
  tightened: { table: string; column: string }[];
  /** Tables that contract drops and creates again, with what else they take over. */
  recreated: { table: string; replaces: Spot[] }[];
}

type Column = PhysicalObject['columns'][number];

/**
 * What a column stands for: its own ID, the attribute it realizes, and each relationship it is a foreign key of. A
 * relationship has a closest match first: the same referenced column, then the same parent table, then any end of it.
 */
function meanings(t: PhysicalObject, c: Column): string[][] {
  return [
    [c.id],
    ...(c.realizes ? [[c.realizes]] : []),
    ...(t.foreignKeys ?? [])
      .filter((f) => f.columns.includes(c.id))
      .map((f) => {
        const link = `${f.realizes} ${f.references.table}`;
        return [`${link} ${f.references.columns[f.columns.indexOf(c.id)]}`, link, f.realizes];
      }),
  ];
}

/**
 * The columns and tables that take over from what alter.contract.sql drops: those that now hold an attribute, a link or
 * a kind that a dropped column or table held. A drop that nothing takes over from is not listed, only refused.
 * `retyped` maps the ID of each column that is added anew and dropped to the name it has while the team fills it.
 */
export function takeovers(from: ModelDoc, model: ModelDoc, recreate: ReadonlySet<string>, retyped: ReadonlyMap<string, string>): Pick<Fill, 'replacements' | 'recreated'> {
  const before = new Map(from.physical.map((t) => [t.id, t]));
  const after = new Map(model.physical.map((t) => [t.id, t]));
  /** Every column that did not hold a meaning before, by that meaning. */
  const holders = new Map<string, { t: PhysicalObject; c: Column }[]>();
  for (const t of model.physical)
    for (const c of t.columns) {
      const old = before.get(t.id);
      const same = retyped.has(c.id) ? undefined : old?.columns.find((x) => x.id === c.id);
      const held = new Set(same ? meanings(old!, same).flat() : []);
      for (const m of meanings(t, c)) if (!held.has(m.at(-1)!)) for (const k of m) holders.set(k, [...(holders.get(k) ?? []), { t, c }]);
    }

  const replaces = new Map<string, Spot[]>();
  const key = (t: PhysicalObject, c?: Column): string => (before.has(t.id) && !recreate.has(t.id) && c ? `${t.id} ${c.id}` : t.id);
  const take = (t: PhysicalObject, c: Column | undefined, old: PhysicalObject, source: Spot): void => {
    // The rows of a recreated table are saved whole, so its own dropped columns need no mention.
    if (recreate.has(t.id) && t.id === old.id) return;
    const list = replaces.get(key(t, c)) ?? [];
    if (!list.some((s) => s.table === source.table && s.column === source.column)) replaces.set(key(t, c), [...list, source]);
  };
  for (const old of from.physical) {
    const now = after.get(old.id);
    // Expand has already renamed a table that stays.
    const table = now && !recreate.has(old.id) ? now.name : old.name;
    for (const c of old.columns) {
      if (now?.columns.some((x) => x.id === c.id) && !retyped.has(c.id)) continue;
      for (const m of meanings(old, c)) for (const h of holders.get(m.find((k) => holders.has(k)) ?? '') ?? []) take(h.t, h.c, old, { table, column: c.name });
      // Which kind a row is moves from the discriminator to the kinds' own tables...
      if (c.role === 'discriminator') for (const t of model.physical) if (!before.has(t.id) && t.realizes.some((o) => old.realizes.includes(o))) take(t, undefined, old, { table, column: c.name });
    }
    // ...and back.
    if (now) continue;
    for (const t of model.physical) {
      const kinds = t.realizes.filter((o) => old.realizes.includes(o) && !before.get(t.id)?.realizes.includes(o));
      const c = t.columns.find((x) => x.role === 'discriminator');
      if (kinds.length && c) take(t, c, old, { table });
    }
  }

  const replacements: Fill['replacements'] = [];
  const recreated: Fill['recreated'] = [];
  for (const t of model.physical) {
    const whole = replaces.get(t.id) ?? [];
    if (recreate.has(t.id)) recreated.push({ table: before.get(t.id)!.name, replaces: whole });
    else if (whole.length) replacements.push({ table: t.name, replaces: whole });
    for (const c of t.columns) {
      const list = replaces.get(`${t.id} ${c.id}`);
      const existing = !retyped.has(c.id) && before.get(t.id)?.columns.some((x) => x.id === c.id);
      if (list) replacements.push({ table: t.name, column: retyped.get(c.id) ?? c.name, ...(existing && { existing }), replaces: list });
    }
  }
  return { replacements, recreated };
}

const show = (s: Spot): string => (s.column === undefined ? `table ${s.table}` : `${s.table}.${s.column}`).replace(/\s+/g, ' ');
const list = (xs: Spot[]): string => xs.map(show).join(', ');

/** The fill as ALTER_NEEDS_BACKFILL, and as comment lines for the header of alter.contract.sql: whoever runs that file may never see the compile. */
export function describeFill(f: Fill): { backfill: Diagnostic[]; header: string } {
  const taken = f.replacements.map((r) => `${r.column === undefined ? 'new ' : ''}${show(r)} from ${list(r.replaces)}${r.existing ? ' (it already holds values, so check that they agree)' : ''}`);
  const blank = f.columns.filter((c) => !f.replacements.some((r) => r.table === c.table && r.column === c.column));
  const saved = f.recreated.map((r) => `${show({ table: r.table })}${r.replaces.length ? ` (also takes over from ${list(r.replaces)})` : ''}`);
  const parts: [items: string[], sentence: string, lead: string][] = [
    [taken, `Before running alter.contract.sql, fill these from the data it drops: ${taken.join('; ')}.`, 'Fill these from the data this file drops:'],
    [blank.map(show), `Fill ${list(blank)} before running alter.contract.sql: it sets them NOT NULL, and existing rows have no value in them.`, 'Fill these new columns, which this file sets NOT NULL:'],
    [f.tightened.map(show), `alter.contract.sql sets these existing columns NOT NULL, which fails if any row has no value in them: ${list(f.tightened)}.`, 'Give every row a value in these existing columns, or SET NOT NULL fails:'],
    [saved, `alter.contract.sql drops these tables and creates them again empty, so save their rows first and load them afterwards: ${saved.join('; ')}.`, 'Save the rows of these tables, which this file drops and creates again empty, and load them afterwards:'],
  ];
  const used = parts.filter(([items]) => items.length);
  if (!used.length) return { backfill: [], header: '' };
  const optional = { ...(f.replacements.length && { replacements: f.replacements }), ...(f.tightened.length && { tightened: f.tightened }), ...(f.recreated.length && { recreated: f.recreated }) };
  return {
    backfill: [
      {
        ...diag('ALTER_NEEDS_BACKFILL', '/physical', null, used.map(([, s]) => s).join(' '), 'Run alter.expand.sql, fill what is listed with your own UPDATE, INSERT or MERGE, then run alter.contract.sql.'),
        details: { columns: f.columns, ...optional },
      },
    ],
    header: `--\n-- Before you run this file:\n${used.map(([items, , lead]) => `--   ${lead}\n${items.map((i) => `--     ${i}\n`).join('')}`).join('')}`,
  };
}
