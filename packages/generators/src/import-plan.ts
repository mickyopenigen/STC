import { physicalName, physicalType, slugify, tableName, uniqueId, type RegistryView } from '@stc/core';
import type { FkColumnPin, LogicalType, ModelDoc, ModelOp } from '@stc/schema';
import { ddlDatabricks } from './ddl-databricks.js';
import { parseDatabricksDdl, sameTable, type ImportIR, type ImportReportItem, type IrForeignKey, type IrName, type IrTable } from './ddl-parse.js';

export interface ImportPlan {
  modelId: string;
  /** Apply in order: the source's catalog and schema (a new model only), VVLs, then objects with their attributes and params, then relationships. */
  ops: ModelOp[];
  /** Source items the ops do not carry (from parsing and planning). */
  unmapped: ImportReportItem[];
}

export interface PlanImportOptions {
  /** ID for a new model; default the first table's schema. Ignored with `existing`. */
  modelId?: string;
}

const TYPES: Readonly<Record<string, LogicalType>> = {
  STRING: 'string', VARCHAR: 'string', CHAR: 'string',
  TINYINT: 'integer', BYTE: 'integer', SMALLINT: 'integer', SHORT: 'integer', INT: 'integer', INTEGER: 'integer',
  BIGINT: 'bigint', LONG: 'bigint',
  DECIMAL: 'decimal', DEC: 'decimal', NUMERIC: 'decimal', FLOAT: 'decimal', REAL: 'decimal', DOUBLE: 'decimal',
  BOOLEAN: 'boolean', DATE: 'date', TIMESTAMP: 'timestamp_tz', TIMESTAMP_LTZ: 'timestamp_tz', TIMESTAMP_NTZ: 'timestamp', BINARY: 'binary',
};
const APPROXIMATE = new Set(['FLOAT', 'REAL', 'DOUBLE']);

/** Whitespace- and case-insensitive physical type comparison. */
export const sameType = (a: string, b: string): boolean => a.replace(/\s+/g, '').toUpperCase() === b.replace(/\s+/g, '').toUpperCase();

/** A DDL column type as a logical type and sizes, plus the physical type the imported column gets. */
function typed(type: string, settings: ModelDoc['settings']) {
  const m = /^([A-Za-z_]+)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?$/.exec(type.trim());
  const base = m?.[1]!.toUpperCase() ?? '';
  const logicalType = TYPES[base] ?? 'string';
  // A decimal needs precision and scale: Spark's DECIMAL defaults to (10,0); FLOAT/DOUBLE get (38,18) plus the override.
  const sizes =
    logicalType === 'decimal'
      ? APPROXIMATE.has(base)
        ? { precision: 38, scale: 18 }
        : { precision: Number(m?.[2] ?? 10), scale: Number(m?.[3] ?? 0) }
      : logicalType === 'string' && m?.[2] !== undefined
        ? { length: Number(m[2]) }
        : {};
  const typ = physicalType({ logicalType, ...sizes }, settings);
  return { base, logicalType, sizes, physical: typ !== undefined && sameType(typ, type) ? typ : type };
}

/** `customer_sk` -> `Customer sk`, which physicalizes back to `customer_sk`; other names stay as written. */
const humanize = (n: string): string => (/^[a-z0-9]+(_[a-z0-9]+)*$/.test(n) ? n.charAt(0).toUpperCase() + n.slice(1).replace(/_/g, ' ') : n);

/** An object table the plan can point relationships at: one being imported, or one already in the model. */
interface Target {
  name: string;
  objectId: string;
  /** Primary-key column names, in attribute order (the order FK columns are generated in). */
  keys: string[];
  /** Column name -> key attribute ID; undefined for a surrogate key. */
  attrOf: Map<string, string | undefined>;
  /** Column name -> its physical type. */
  typeOf: Map<string, string>;
  /** Its primary key holds a relationship's FK column, which physicalize cannot reference (#217). */
  fkInKey: () => boolean;
}

/** The referenced table and the FK column for each of its key columns. */
interface FkMap {
  to: Target;
  colFor: Map<string, string>;
}

/**
 * Pure: ImportIR -> model ops (D29, ARCHITECTURE Decision 16). Tables become logical objects with `1:1`
 * physicalization params (column name/type overrides, partitioning, clustering, properties) chosen so that
 * physicalize regenerates the source; FKs to a table's primary key become 1:N relationships (FK columns are then
 * generated, not attributes), except FK columns in the primary key, CLUSTER BY or PARTITIONED BY, which become
 * attributes declaring `fkOf` so they can carry the key role and clustering (D43); all-FK tables become M:N bridges; CHECK `IN` lists become proposed VVLs and
 * `>=`/`<=` become min/max. Nothing physical is written (D23). With `existing`, tables already in its physical
 * layer are left alone and only referenced.
 */
export function planImport(ir: ImportIR, existing?: ModelDoc, options: PlanImportOptions = {}): ImportPlan {
  const settings = existing?.settings ?? {};
  const ns = settings.namingStandard;
  const modelId = existing?.model.id ?? options.modelId ?? slugify(ir.tables[0]?.schema ?? 'imported');
  const unmapped: ImportReportItem[] = [...ir.unmapped, ...ir.views.map((v) => ({ category: 'lost' as const, table: v.name, item: 'CREATE VIEW', message: 'Views are not imported: physicalization has no view pattern.' }))];
  const note = (category: ImportReportItem['category'], table: string, item: string, message: string): void => void unmapped.push({ category, table, item, message });
  const taken = {
    obj: new Set(existing?.objects.map((o) => o.id)),
    att: new Set(existing?.objects.flatMap((o) => o.attributes.map((a) => a.id))),
    rel: new Set(existing?.relationships.map((r) => r.id)),
    vvl: new Set(existing?.vvls.map((v) => v.id)),
  };
  const newId = <P extends keyof typeof taken>(prefix: P, name: string): string => {
    const id = uniqueId(prefix, name, taken[prefix]);
    taken[prefix].add(id);
    return id;
  };

  const targets: Target[] = (existing?.physical ?? []).flatMap((t) => {
    const objectId = t.realizes[0];
    if (!objectId?.startsWith('obj_')) return [];
    const col = (id: string) => t.columns.find((c) => c.id === id)!;
    const fkInKey = (t.foreignKeys ?? []).some((f) => f.realizes.startsWith('rel_') && f.columns.some((id) => t.primaryKey?.includes(id)));
    return [{ name: t.name, objectId, fkInKey: () => fkInKey, keys: (t.primaryKey ?? []).map((id) => col(id).name), attrOf: new Map(t.columns.map((c) => [c.name, c.realizes])), typeOf: new Map(t.columns.map((c) => [c.name, c.physicalType])) }];
  });
  const fresh = ir.tables.filter((t) => {
    const known = targets.find((x) => x.name === t.name);
    if (known) note('changed', t.name, 'CREATE TABLE', `Already in the model as ${known.objectId}; left unchanged.`);
    return !known;
  });
  const pkCols = (t: IrTable): Set<string> => new Set(t.primaryKey?.columns ?? []);
  const overlapsKey = (t: IrTable, fk: IrForeignKey): boolean => fk.columns.some((c) => pkCols(t).has(c));
  const mayHaveFkInKey = (ref: IrName): boolean =>
    fresh.some((x) => sameTable(x, ref) && x.foreignKeys.some((f) => overlapsKey(x, f))) || targets.some((x) => x.name === ref.name && x.fkInKey());
  // All columns are FK columns (each in exactly one of two FKs), all NOT NULL, and they are the primary key.
  const isBridge = (t: IrTable): boolean =>
    t.foreignKeys.length === 2 &&
    !t.partitionBy && !t.clusterBy && !t.tableProperties &&
    t.columns.every((c) => c.notNull && pkCols(t).has(c.name) && t.foreignKeys.filter((f) => f.columns.includes(c.name)).length === 1) &&
    pkCols(t).size === t.columns.length &&
    !t.foreignKeys.some((f) => mayHaveFkInKey(f.references)); // imported as an object instead, so its columns survive
  const bridges = fresh.filter(isBridge);
  const tables = fresh.filter((t) => !isBridge(t));

  const vvlOps: ModelOp[] = [];
  const objectOps: ModelOp[] = [];
  const relOps: ModelOp[] = [];
  const objectOf = new Map<IrTable, Target>();
  for (const t of tables) {
    const keys = t.columns.filter((c) => pkCols(t).has(c.name)).map((c) => c.name);
    objectOf.set(t, { name: t.name, objectId: newId('obj', humanize(t.name)), fkInKey: () => fkInKey(t), keys, attrOf: new Map(), typeOf: new Map(t.columns.map((c) => [c.name, typed(c.type, settings).physical])) });
  }
  const resolve = (ref: IrName): Target | undefined =>
    [...objectOf].find(([t]) => sameTable(t, ref))?.[1] ?? (ref.schema === undefined || ref.schema === modelId ? targets.find((x) => x.name === ref.name) : undefined);
  /** FK columns kept as attributes declaring fkOf (D43): those the primary key, CLUSTER BY or PARTITIONED BY name. */
  const declares = (t: IrTable): Set<string> => new Set([...pkCols(t), ...(t.clusterBy ?? []), ...(t.partitionBy ?? [])]);
  /** FK column for each referenced key column, or why the FK cannot be a relationship. */
  const fkMap = (t: IrTable, fk: IrForeignKey): FkMap | string => {
    const to = resolve(fk.references);
    if (!to) return `References ${fk.references.name}, which is not an object table in this import or model (cross-model FKs need a registry link: stc registry link).`;
    const refs = fk.references.columns.length ? fk.references.columns : to.keys;
    if (!to.keys.length || refs.length !== fk.columns.length || refs.length !== to.keys.length || !to.keys.every((k) => refs.includes(k)))
      return `References columns of ${to.name} other than its primary key; kept as plain columns.`;
    if (to.fkInKey()) return `The primary key of ${to.name} contains a foreign key column, which a relationship cannot reference yet; kept as plain columns.`;
    if (!isBridge(t) && refs.some((r, k) => declares(t).has(fk.columns[k]!) && !sameType(t.columns.find((c) => c.name === fk.columns[k])?.type ?? '', to.typeOf.get(r) ?? '')))
      return `A column in the primary key, CLUSTER BY or PARTITIONED BY has a different type from the ${to.name} key it references; kept as plain columns.`;
    return { to, colFor: new Map(refs.map((r, k) => [r, fk.columns[k]!])) };
  };
  /** Each FK of `t` with its map or why it is not a relationship; memoized, as fkInKey of one table depends on the FKs of others. */
  const links = new Map<IrTable, { fk: IrForeignKey; m: FkMap | string }[]>();
  const resolving = new Set<IrTable>();
  const linksOf = (t: IrTable): { fk: IrForeignKey; m: FkMap | string }[] => {
    const known = links.get(t);
    if (known) return known;
    resolving.add(t);
    const claimed = new Set<string>();
    const out = t.foreignKeys.map((fk) => {
      let m = fkMap(t, fk);
      if (typeof m !== 'string' && fk.columns.some((c) => claimed.has(c))) m = 'Shares columns with another FK; kept as plain columns.';
      if (typeof m !== 'string') fk.columns.forEach((c) => claimed.add(c));
      return { fk, m };
    });
    resolving.delete(t);
    links.set(t, out);
    return out;
  };
  // In a cycle of FKs (including a self-reference) any FK in the key counts, so the outcome never depends on itself.
  const fkInKey = (t: IrTable): boolean => (resolving.has(t) ? t.foreignKeys.some((f) => overlapsKey(t, f)) : linksOf(t).some(({ fk, m }) => typeof m !== 'string' && overlapsKey(t, fk)));
  const pins = (end: 'from' | 'to', m: FkMap, skip = new Set<string>()): FkColumnPin[] =>
    m.to.keys.flatMap((k) => {
      const name = m.colFor.get(k)!;
      const attr = m.to.attrOf.get(k);
      return name === k || skip.has(name) ? [] : [{ end, ...(attr !== undefined && { attr }), name }];
    });
  const vvls = new Map<string, string>();

  // Pass 1 assigns every attribute ID first, so an fkOf or pin can name a key attribute of a table planned later.
  const planned = tables.map((t) => {
    const self = objectOf.get(t)!;
    const fks: { fk: IrForeignKey; m: FkMap; id: string; relName: string }[] = [];
    const claimed = new Set<string>();
    for (const { fk, m } of linksOf(t)) {
      if (typeof m === 'string') {
        note('lost', t.name, `FOREIGN KEY (${fk.columns.join(', ')})`, m);
        continue;
      }
      const relName = humanize(`${m.to.name}_${t.name}`);
      fks.push({ fk, m, id: newId('rel', relName), relName });
      fk.columns.forEach((c) => claimed.add(c));
    }
    const generated = new Set([...claimed].filter((c) => !declares(t).has(c)));
    for (const c of t.columns) if (!generated.has(c.name)) self.attrOf.set(c.name, newId('att', humanize(c.name)));
    return { t, self, fks, generated };
  });

  for (const { t, self, fks, generated } of planned) {
    /** Column -> the fkOf it declares and the key column's physical type. */
    const fkOf = new Map(
      fks.flatMap(({ m, id }) =>
        [...m.colFor].filter(([, c]) => !generated.has(c)).map(([k, c]) => {
          const attr = m.to.attrOf.get(k);
          return [c, { fkOf: { relationship: id, ...(attr !== undefined && { attr }) }, keyType: m.to.typeOf.get(k)! }] as const;
        }),
      ),
    );
    objectOps.push({ op: 'addObject', id: self.objectId, name: humanize(t.name), layers: ['logical'], ...(t.comment !== undefined && { fields: { description: t.comment } }) });

    const columns: { attr: string; physicalName?: string; physicalType?: string }[] = [];
    for (const c of t.columns) {
      if (generated.has(c.name)) continue;
      const name = humanize(c.name);
      const id = self.attrOf.get(c.name)!;
      const fk = fkOf.get(c.name);
      const { base, logicalType, sizes, physical } = typed(c.type, settings);
      if (!TYPES[base] || APPROXIMATE.has(base)) note('changed', t.name, `${c.name} ${c.type}`, `No exact logical type; imported as ${logicalType} with a physicalType override.`);
      const pk = pkCols(t).has(c.name);
      const fields: Record<string, unknown> = {
        ...sizes,
        ...(c.comment !== undefined && { description: c.comment }),
        ...(pk && { keyRole: 'primary' }),
        ...(fk && { fkOf: fk.fkOf }),
        ...(c.notNull ? { nullable: false } : pk ? { nullable: true } : {}),
      };
      for (const ck of t.checks.filter((x) => x.column === c.name)) {
        if (ck.in) {
          if (new Set(ck.in).size !== ck.in.length) {
            note('lost', t.name, `CHECK (${ck.expr})`, 'The IN list repeats a value; no VVL proposed.');
          } else {
            const key = JSON.stringify([name, ck.in]);
            if (!vvls.has(key)) {
              const vvl = newId('vvl', name);
              vvls.set(key, vvl);
              vvlOps.push({ op: 'addVvl', id: vvl, name, values: ck.in.map((code) => ({ code })) });
              note('proposed', t.name, `CHECK (${ck.expr})`, `Proposed VVL ${vvl}; review its labels.`);
            }
            fields.vvlRef = vvls.get(key);
          }
        }
        if (ck.min !== undefined) fields.min = ck.min;
        if (ck.max !== undefined) fields.max = ck.max;
      }
      objectOps.push({ op: 'addAttribute', objectId: self.objectId, id, name, logicalType, ...(Object.keys(fields).length && { fields }) } as ModelOp);
      // A declared FK column's type must equal the key's exactly (fkMap checked they are the same type).
      const want = fk?.keyType ?? physical;
      const o = {
        ...(physicalName(name, ns) !== c.name && { physicalName: c.name }),
        ...(physicalType({ logicalType, ...sizes }, settings) !== want && { physicalType: want }),
      };
      if (Object.keys(o).length) columns.push({ attr: id, ...o });
    }
    for (const ck of t.checks) {
      if (ck.column === undefined || !self.attrOf.has(ck.column)) note('lost', t.name, `CHECK (${ck.expr})`, 'Only IN lists and >=/<= bounds on a non-FK column are imported.');
    }
    const attrs = (what: string, cols: string[] | undefined): string[] | undefined => {
      if (!cols) return undefined;
      if (cols.every((c) => self.attrOf.has(c))) return cols.map((c) => self.attrOf.get(c)!);
      note('lost', t.name, `${what} (${cols.join(', ')})`, 'Names a column the table does not have; not imported.');
      return undefined;
    };
    const [partitionBy, clusterBy] = [attrs('PARTITIONED BY', t.partitionBy), attrs('CLUSTER BY', t.clusterBy)];
    const params = {
      ...(tableName(humanize(t.name), ns) !== t.name && { tableName: t.name }),
      ...(columns.length && { columns }),
      ...(partitionBy && { partitionBy }),
      ...(clusterBy && { clusterBy }),
      ...(t.tableProperties && { tableProperties: t.tableProperties }),
    };
    if (Object.keys(params).length) objectOps.push({ op: 'setPhysicalization', target: self.objectId, physicalization: { pattern: '1:1', params } } as ModelOp);

    // FK columns become relationships with pinned column names (D43 default), or attributes declaring fkOf (above).
    for (const { fk, m, id, relName } of fks) {
      const notNull = fk.columns.every((c) => t.columns.find((x) => x.name === c)?.notNull);
      relOps.push({ op: 'addRelationship', id, name: relName, from: m.to.objectId, to: self.objectId, cardinality: '1:N', ...(notNull && { toOptional: false }) });
      const fkColumns = pins('from', m, new Set(fkOf.keys()));
      if (fkColumns.length) relOps.push({ op: 'setPhysicalization', target: id, physicalization: { params: { fkColumns } } } as ModelOp);
    }
  }

  for (const t of bridges) {
    const [a, b] = t.foreignKeys.map((fk) => fkMap(t, fk));
    if (typeof a === 'string' || typeof b === 'string') {
      note('lost', t.name, 'bridge table', `Not imported: ${typeof a === 'string' ? a : b}`);
      continue;
    }
    const name = humanize(t.name);
    const id = newId('rel', name);
    relOps.push({ op: 'addRelationship', id, name, from: a!.to.objectId, to: b!.to.objectId, cardinality: 'M:N', ...(t.comment !== undefined && { description: t.comment }) });
    const fkColumns = [...pins('from', a!), ...pins('to', b!)];
    const params = { ...(tableName(name, ns) !== t.name && { tableName: t.name }), ...(fkColumns.length && { fkColumns }) };
    relOps.push({ op: 'setPhysicalization', target: id, physicalization: { pattern: 'bridge', ...(Object.keys(params).length && { params }) } } as ModelOp);
  }
  // Kept only where they differ from the defaults, so the model compiles back to where the tables are (D74).
  const { catalog, schema } = ir.tables[0] ?? {};
  const named = (n: string | undefined, fallback: string): boolean => n !== undefined && n !== fallback && /^[^\s./]+$/.test(n);
  const ddl = { ...(named(catalog, 'main') && { catalog }), ...(named(schema, modelId) && { schema }) };
  const settingsOps: ModelOp[] = !existing && Object.keys(ddl).length ? [{ op: 'updateSettings', set: { ddl } }] : [];
  return { modelId, ops: [...settingsOps, ...vvlOps, ...objectOps, ...relOps], unmapped };
}

/**
 * Residuals (ARCHITECTURE flow E): compiles the physicalized `model` with ddl-databricks, parses it back and reports
 * every way a source table differs from what the model regenerates. Empty means the import round-trips exactly.
 */
export function verifyImport(ir: ImportIR, model: ModelDoc, registry?: RegistryView): ImportReportItem[] {
  const options = {}; // the model's own settings, like the user's next compile
  const refused = (ddlDatabricks.check?.(model, registry, options) ?? []).find((d) => d.severity === 'error');
  if (refused) return [{ category: 'lost', item: 'verification', message: `Not verified: ${refused.message}` }];
  const out = parseDatabricksDdl(ddlDatabricks.compile(model, registry, options)[0]!.content);
  const items: ImportReportItem[] = [];
  const json = (v: unknown): string => JSON.stringify(v) ?? 'none';
  const sorted = (xs: unknown[]): unknown[] => xs.map((x) => [json(x), x] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, x]) => x);
  for (const src of ir.tables) {
    const gen = out.tables.find((x) => x.name === src.name);
    const differs = (item: string, a: unknown, b: unknown, lost = b === undefined): void => {
      if (json(a) !== json(b)) items.push({ category: lost ? 'lost' : 'changed', table: src.name, item, message: `Source ${json(a)}; regenerated ${json(b)}.` });
    };
    if (!gen) {
      items.push({ category: 'lost', table: src.name, item: 'table', message: 'Not regenerated by the model.' });
      continue;
    }
    differs('schema', [src.catalog ?? gen.catalog, src.schema ?? gen.schema], [gen.catalog, gen.schema]);
    for (const c of src.columns) {
      const g = gen.columns.find((x) => x.name === c.name);
      differs(`column ${c.name}`, { ...c, type: c.type.replace(/\s+/g, '').toUpperCase() }, g && { ...g, type: g.type.replace(/\s+/g, '').toUpperCase() }, !g || (c.comment !== undefined && g.comment === undefined));
    }
    for (const g of gen.columns) if (!src.columns.some((c) => c.name === g.name)) differs(`column ${g.name}`, undefined, g);
    /** Some source entry has no regenerated counterpart, whatever the constraint names and order. */
    const missing = <T>(a: readonly T[], b: readonly T[], same: (x: T) => unknown): boolean => a.some((x) => !b.some((y) => json(same(x)) === json(same(y))));
    const order = (cols: { name: string }[], other: { name: string }[]): string[] => cols.map((c) => c.name).filter((n) => other.some((o) => o.name === n));
    differs('column order', order(src.columns, gen.columns), order(gen.columns, src.columns));
    differs('primary key', src.primaryKey, gen.primaryKey, missing(src.primaryKey?.columns ?? [], gen.primaryKey?.columns ?? [], (c) => c));
    const fk = (f: IrForeignKey) => ({ ...f, references: { name: f.references.name, columns: f.references.columns } });
    differs('foreign keys', sorted(src.foreignKeys.map(fk)), sorted(gen.foreignKeys.map(fk)), missing(src.foreignKeys, gen.foreignKeys, (f) => [f.references.name, sorted(f.columns)]));
    const ck = (c: IrTable['checks'][number]) => (c.column !== undefined ? { ...c, expr: undefined } : { name: c.name, expr: c.expr.replace(/\s+/g, ' ') });
    differs('checks', sorted(src.checks.map(ck)), sorted(gen.checks.map(ck)), missing(src.checks, gen.checks, (c) => ({ ...ck(c), name: undefined, orNull: undefined })));
    differs('partitioned by', src.partitionBy, gen.partitionBy);
    differs('cluster by', src.clusterBy, gen.clusterBy);
    differs('comment', src.comment, gen.comment);
    differs('table properties', src.tableProperties, gen.tableProperties, missing(src.tableProperties ?? [], gen.tableProperties ?? [], (p) => p.key));
  }
  return items;
}
