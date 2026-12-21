import { parseRef, type RegistryView } from '@stc/core';
import type { Expectation, Expr, ModelDoc, ModelObject, Operand, PhysicalObject } from '@stc/schema';
import { businessKey, findAttr, findObject, modelOf, vvlOf, type Scope } from './resolve.js';

export type Dialect = 'duckdb';

const OPS = { eq: '=', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=' } as const;
const ident = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const literal = (v: string | number | boolean): string => (typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : typeof v === 'number' ? JSON.stringify(v) : v ? 'TRUE' : 'FALSE');

/**
 * One expectation as a read-only DuckDB query whose result rows are its failures: zero rows = pass. Row-level checks
 * return the failing rows (`SELECT *`, so any row-index column the caller adds comes along); set-level checks return
 * the failing groups or count. Tables are the model's physical tables as `"<modelId>"."<table name>"`, columns
 * their physical names, so the physical layer must be current. Pure string building; never executed here.
 * Throws on a reference checkSatisfiable would have reported, or an object without exactly one 1:1/scd2 table.
 */
export function toSql(e: Expectation, dialect: Dialect, model: ModelDoc, registry?: RegistryView): string {
  if (dialect !== 'duckdb') throw new Error(`Unsupported SQL dialect ${String(dialect)}.`);
  const s: Scope = { model, registry };
  const c = e.check;
  const scope = (objectRef: string): Table => tableOf(objectRef, s);
  const where = (t: Table, ...conds: string[]): string => {
    const all = [...(e.applicableWhen ? [`(${expr(e.applicableWhen, t, s)}) IS TRUE`] : []), ...conds];
    return all.length ? ` WHERE ${all.join(' AND ')}` : '';
  };
  const fails = (t: Table, pass: string): string => `SELECT * FROM ${t.sql}${where(t, `(${pass}) IS FALSE`)}`;

  switch (c.kind) {
    case 'notNull': {
      const t = scope(ownerOf(c.attr, s));
      return `SELECT * FROM ${t.sql}${where(t, `${t.col(c.attr)} IS NULL`)}`;
    }
    case 'inVvl': {
      const a = findAttr(c.attr, s)!;
      const t = scope(ownerOf(c.attr, s));
      const codes = vvlOf(a.attr, a.model, s)!.values.filter((v) => v.status !== 'deprecated').map((v) => literal(v.code));
      return fails(t, `${t.col(c.attr)} IN (${codes.join(', ')})`);
    }
    case 'range': {
      const t = scope(ownerOf(c.attr, s));
      const col = t.col(c.attr);
      const parts = [...(c.min !== undefined ? [`${col} >= ${literal(c.min)}`] : []), ...(c.max !== undefined ? [`${col} <= ${literal(c.max)}`] : [])];
      return fails(t, parts.join(' AND '));
    }
    case 'format': {
      const t = scope(ownerOf(c.attr, s));
      return fails(t, `regexp_full_match(CAST(${t.col(c.attr)} AS VARCHAR), ${literal(c.pattern)})`);
    }
    case 'unique': {
      // SQL UNIQUE semantics: a row with a NULL key column is never a duplicate.
      const t = scope(ownerOf(c.attrs[0]!, s));
      const cols = c.attrs.map((a) => t.col(a));
      return `SELECT * FROM ${t.sql}${where(t, ...cols.map((x) => `${x} IS NOT NULL`))} QUALIFY count(*) OVER (PARTITION BY ${cols.join(', ')}) > 1`;
    }
    case 'rowRule': {
      const t = scope(c.object);
      return fails(t, expr(c.expr, t, s));
    }
    case 'rowCount': {
      const t = scope(c.object);
      const parts = [...(c.min !== undefined ? [`count(*) >= ${c.min}`] : []), ...(c.max !== undefined ? [`count(*) <= ${c.max}`] : [])];
      return `SELECT count(*) AS row_count FROM ${t.sql}${where(t)} HAVING NOT (${parts.join(' AND ')})`;
    }
    case 'aggregate': {
      const t = scope(c.object);
      const m = c.measure === undefined ? '*' : t.col(c.measure);
      const agg = c.aggregation === 'countDistinct' ? `count(DISTINCT ${m})` : `${c.aggregation}(${m})`;
      const groups = (c.groupBy ?? []).map((g) => t.col(g));
      const select = [...groups, `${agg} AS value`].join(', ');
      const filter = c.filter ? [`(${expr(c.filter, t, s)}) IS TRUE`] : [];
      const groupBy = groups.length ? ` GROUP BY ${groups.join(', ')}` : '';
      // IS NOT TRUE: an aggregate over no rows (NULL) fails rather than passing silently.
      return `SELECT ${select} FROM ${t.sql}${where(t, ...filter)}${groupBy} HAVING (${agg} ${OPS[c.cmp]} ${literal(c.value)}) IS NOT TRUE`;
    }
    case 'noOverlap':
    case 'noGaps': {
      // Validity intervals are half-open [valid_from, valid_to); valid_to is NULL on the current version.
      const t = scope(c.object);
      const key = businessKey(t.object, t.model).map((a) => t.col(a)).join(', ');
      const from = t.role('validFrom');
      const to = t.role('validTo');
      const test =
        c.kind === 'noOverlap'
          ? `max(coalesce(${to}, CAST('infinity' AS TIMESTAMP))) OVER (PARTITION BY ${key} ORDER BY ${from}, ${to} ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > ${from}`
          : `lead(${from}) OVER (PARTITION BY ${key} ORDER BY ${from}) > ${to}`;
      return `SELECT * FROM ${t.sql}${where(t)} QUALIFY ${test}`;
    }
    case 'referential':
      return referential(c.relationship, e, s);
  }
}

interface Table {
  sql: string;
  object: ModelObject;
  model: ModelDoc;
  /** Physical column realizing an attribute. */
  col(attrRef: string): string;
  role(role: 'validFrom' | 'validTo'): string;
}

function ownerOf(attrRef: string, s: Scope): string {
  const a = findAttr(attrRef, s);
  if (!a) throw new Error(`Attribute ${attrRef} does not resolve.`);
  return a.model === s.model ? a.object.id : `${a.model.model.id}:${a.object.id}`;
}

// shortcut: subtype.rollup/split tables hold several objects (or one object in several tables); not compiled until
// a check on a subtype is needed.
function tableOf(objectRef: string, s: Scope): Table {
  const found = findObject(objectRef, s);
  if (!found) throw new Error(`Object ${objectRef} does not resolve.`);
  const { model, object } = found;
  const tables = model.physical.filter((t) => t.realizes.some((r) => parseRef(r).id === object.id));
  const t = tables[0];
  if (tables.length !== 1 || t!.realizes.length !== 1) throw new Error(`${object.id} is not realized by exactly one table of its own; run stc physicalize or check its pattern.`);
  return table(model, t!, object);
}

function table(model: ModelDoc, t: PhysicalObject, object: ModelObject): Table {
  const named = (pred: (c: PhysicalObject['columns'][number]) => boolean, what: string): string => {
    const c = t.columns.find(pred);
    if (!c) throw new Error(`Table ${t.id} has no column for ${what}; run stc physicalize.`);
    return ident(c.name);
  };
  return {
    sql: `${ident(model.model.id)}.${ident(t.name)}`,
    object,
    model,
    col: (a) => named((c) => c.realizes !== undefined && parseRef(c.realizes).id === parseRef(a).id, a),
    role: (r) => named((c) => c.role === r, r),
  };
}

function expr(e: Expr, t: Table, s: Scope): string {
  const operand = (o: Operand): string => ('attr' in o ? t.col(o.attr) : literal(o.value));
  switch (e.op) {
    case 'and':
    case 'or':
      return e.args.map((x) => `(${expr(x, t, s)})`).join(e.op === 'and' ? ' AND ' : ' OR ');
    case 'not':
      return `NOT (${expr(e.arg, t, s)})`;
    case 'isNull':
      return `${operand(e.arg)} IS NULL`;
    case 'in':
      return `${operand(e.left)} IN (${e.values.map(literal).join(', ')})`;
    default:
      return `${operand(e.left)} ${OPS[e.op]} ${operand(e.right)}`;
  }
}

/**
 * Child rows whose FK (every column non-null, MATCH SIMPLE) finds no parent row, for every physical FK realizing the
 * relationship or registry link. Bridge FKs all sit on the bridge table.
 */
function referential(rel: string, e: Expectation, s: Scope): string {
  const { modelId, id } = parseRef(rel);
  const owner = id.startsWith('lnk_') ? s.registry?.doc.links.find((l) => l.id === id)?.physicalization?.owner : (modelId ?? s.model.model.id);
  const m = owner === undefined ? undefined : modelOf(`${owner}:${id}`, s);
  const holders = (m?.physical ?? []).filter((t) => t.foreignKeys?.some((fk) => parseRef(fk.realizes).id === id));
  if (holders.length !== 1) throw new Error(`${rel} is not realized by foreign keys on exactly one table; run stc physicalize.`);
  const child = holders[0]!;
  const name = (tbl: PhysicalObject, colId: string): string => ident(tbl.columns.find((c) => c.id === colId)!.name);
  const missing = child.foreignKeys!.filter((fk) => parseRef(fk.realizes).id === id).map((fk) => {
    const { modelId: pm, id: pt } = parseRef(fk.references.table);
    const pModel = pm === null ? m! : s.registry?.model(pm);
    const parent = pModel?.physical.find((x) => x.id === pt);
    if (!parent) throw new Error(`${fk.references.table} does not resolve.`);
    const cols = fk.columns.map((c) => name(child, c));
    const join = cols.map((c, k) => `p.${name(parent, parseRef(fk.references.columns[k]!).id)} = c.${c}`).join(' AND ');
    return `(${cols.map((c) => `c.${c} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${ident(pModel!.model.id)}.${ident(parent.name)} AS p WHERE ${join}))`;
  });
  const childObj = m!.objects.find((o) => child.realizes.some((r) => parseRef(r).id === o.id));
  if (e.applicableWhen && !childObj) throw new Error(`${rel} is realized by a bridge table, which has no attributes for applicableWhen.`);
  const aw = e.applicableWhen ? [`(${expr(e.applicableWhen, table(m!, child, childObj!), s)}) IS TRUE`] : [];
  return `SELECT c.* FROM ${ident(m!.model.id)}.${ident(child.name)} AS c WHERE ${[...aw, missing.length > 1 ? `(${missing.join(' OR ')})` : missing[0]!].join(' AND ')}`;
}
