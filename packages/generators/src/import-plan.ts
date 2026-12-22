import { physicalName, physicalType, slugify, tableName, uniqueId, type RegistryView } from '@stc/core';
import type { FkColumnPin, LogicalType, ModelDoc, ModelOp } from '@stc/schema';
import { ddlDatabricks } from './ddl-databricks.js';
import { parseDatabricksDdl, sameTable, type ImportIR, type ImportReportItem, type IrCheck, type IrColumn, type IrForeignKey, type IrName, type IrTable } from './ddl-parse.js';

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
  /** Column name -> what identifies its value: the column itself, or for a table already in the model the key it comes from. */
  node: (column: string) => string;
}

/** The referenced table and the FK column for each of its key columns. */
interface FkMap {
  to: Target;
  colFor: Map<string, string>;
}

/** One source FK with its map, or why it is not a relationship. */
interface FkLink {
  fk: IrForeignKey;
  m: FkMap | string;
}

/**
 * Pure: ImportIR -> model ops (D29, ARCHITECTURE Decision 16). Tables become logical objects with `1:1`
 * physicalization params (column name/type overrides, partitioning, clustering, properties) chosen so that
 * physicalize regenerates the source; FKs to a table's primary key become 1:N relationships (FK columns are then
 * generated, not attributes), except FK columns in the primary key, CLUSTER BY or PARTITIONED BY, in several FKs, or
 * NOT NULL next to a nullable one, which become attributes declaring `fkOf` (D43, D75; the other FKs sharing the column
 * pin its name); all-FK tables become M:N bridges; CHECK `IN` lists become proposed VVLs and
 * `>=`/`<=` become min/max. Nothing physical is written (D23). With `existing`, tables already in its physical
 * layer are left alone and only referenced.
 */
export function planImport(ir: ImportIR, existing?: ModelDoc, options: PlanImportOptions = {}): ImportPlan {
  const settings = existing?.settings ?? {};
  const ns = settings.namingStandard;
  const modelId = existing?.model.id ?? options.modelId ?? slugify(ir.tables[0]?.schema ?? 'imported');
  const unmapped: ImportReportItem[] = [...ir.unmapped, ...ir.views.map((v) => ({ category: 'lost' as const, table: v.name, item: 'CREATE VIEW', message: 'Views are not imported.' }))];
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
    return [{ name: t.name, objectId, node: (c) => existingOrigin(existing!, t, t.columns.find((x) => x.name === c)!), keys: (t.primaryKey ?? []).map((id) => col(id).name), attrOf: new Map(t.columns.map((c) => [c.name, c.realizes])), typeOf: new Map(t.columns.map((c) => [c.name, c.physicalType])) }];
  });
  const fresh = ir.tables.filter((t) => {
    const known = targets.find((x) => x.name === t.name);
    if (known) note('changed', t.name, 'CREATE TABLE', `Already in the model as ${existing!.objects.find((o) => o.id === known.objectId)?.name ?? known.name}; left unchanged.`);
    return !known;
  });
  const pkCols = (t: IrTable): Set<string> => new Set(t.primaryKey?.columns ?? []);
  // All columns are FK columns (each in exactly one of two FKs), all NOT NULL, and they are the primary key. A table that
  // FKs reference becomes an object, since a relationship cannot start at another relationship's link table.
  const isBridge = (t: IrTable): boolean =>
    t.foreignKeys.length === 2 &&
    !t.partitionBy && !t.clusterBy && !t.tableProperties &&
    t.columns.every((c) => c.notNull && pkCols(t).has(c.name) && t.foreignKeys.filter((f) => f.columns.includes(c.name)).length === 1) &&
    pkCols(t).size === t.columns.length &&
    !ir.tables.some((x) => x.foreignKeys.some((f) => sameTable(t, f.references)));
  const bridges = fresh.filter(isBridge);
  const tables = fresh.filter((t) => !isBridge(t));

  const vvlOps: ModelOp[] = [];
  const objectOps: ModelOp[] = [];
  const relOps: ModelOp[] = [];
  const objectOf = new Map<IrTable, Target>();
  for (const t of tables) {
    const keys = t.columns.filter((c) => pkCols(t).has(c.name)).map((c) => c.name);
    const objectId = newId('obj', humanize(t.name));
    objectOf.set(t, { name: t.name, objectId, node: (c) => `${objectId}.${c}`, keys, attrOf: new Map(), typeOf: new Map(t.columns.map((c) => [c.name, typed(c.type, settings).physical])) });
  }
  const resolve = (ref: IrName): Target | undefined =>
    [...objectOf].find(([t]) => sameTable(t, ref))?.[1] ?? (ref.schema === undefined || ref.schema === modelId ? targets.find((x) => x.name === ref.name) : undefined);
  /** FK columns kept as attributes declaring fkOf: those a generated FK column cannot stand for (see above). */
  const declares = (t: IrTable): Set<string> => {
    const nullable = new Set(t.columns.filter((c) => !c.notNull).map((c) => c.name));
    const fkCols = t.foreignKeys.flatMap((f) => (f.columns.some((c) => nullable.has(c)) ? f.columns.filter((c) => !nullable.has(c)) : []));
    const shared = t.foreignKeys.flatMap((f, i) => f.columns.filter((c) => t.foreignKeys.some((g, j) => j !== i && g.columns.includes(c))));
    return new Set([...pkCols(t), ...(t.clusterBy ?? []), ...(t.partitionBy ?? []), ...fkCols, ...shared]);
  };
  /** FK column for each referenced key column, or why the FK cannot be a relationship. */
  const fkMap = (t: IrTable, fk: IrForeignKey): FkMap | string => {
    const to = resolve(fk.references);
    if (!to) return `References ${fk.references.name}, which is not an object table in this import or model (cross-model FKs need a registry link: stc registry link).`;
    const refs = fk.references.columns.length ? fk.references.columns : to.keys;
    if (!to.keys.length || refs.length !== fk.columns.length || refs.length !== to.keys.length || !to.keys.every((k) => refs.includes(k)))
      return `References columns of ${to.name} other than its primary key; kept as plain columns.`;
    if (!isBridge(t) && refs.some((r, k) => declares(t).has(fk.columns[k]!) && !sameType(t.columns.find((c) => c.name === fk.columns[k])?.type ?? '', to.typeOf.get(r) ?? '')))
      return `A column has a different type from the ${to.name} key it references; kept as plain columns.`;
    return { to, colFor: new Map(refs.map((r, k) => [r, fk.columns[k]!])) };
  };
  /** Each FK with its map, or why it is not a relationship. */
  const linksOf = new Map(tables.map((t) => [t, t.foreignKeys.map((fk): FkLink => ({ fk, m: fkMap(t, fk) }))]));
  const roots = keyRoots([...linksOf].map(([t, links]) => ({ node: objectOf.get(t)!.node, links })));
  const same = (a: FkLink, b: FkLink): boolean => typeof a.m !== 'string' && typeof b.m !== 'string' && a.m.to === b.m.to && json([...a.m.colFor].sort()) === json([...b.m.colFor].sort());
  const types = new Map([...objectOf.values(), ...targets].flatMap((x) => x.keys.map((k) => [x.node(k), x.typeOf.get(k)!] as const)));
  /** The type the key column gets: a key that is itself an FK column takes the type of the key it comes from. */
  const keyType = (to: Target, k: string): string => types.get(roots(to.node(k)).root) ?? to.typeOf.get(k)!;
  /** `declaredBy`: column -> the relationship its attribute declares; the others name the column too, which makes them share it (D75). */
  const pins = (end: 'from' | 'to', m: FkMap, id: string, declaredBy = new Map<string, string>()): FkColumnPin[] =>
    m.to.keys.flatMap((k) => {
      const name = m.colFor.get(k)!;
      const attr = m.to.attrOf.get(k);
      const by = declaredBy.get(name);
      return by === id || (by === undefined && name === k) ? [] : [{ end, ...(attr !== undefined && { attr }), name }];
    });
  const vvls = new Map<string, string>();

  // Pass 1 assigns every attribute ID first, so an fkOf or pin can name a key attribute of a table planned later.
  const planned = tables.map((t) => {
    const self = objectOf.get(t)!;
    const fks: { fk: IrForeignKey; m: FkMap; id: string; relName: string }[] = [];
    const claimed = new Set<string>();
    for (const [i, link] of linksOf.get(t)!.entries()) {
      const { fk, m } = link;
      if (typeof m !== 'string' && linksOf.get(t)!.slice(0, i).some((x) => same(x, link))) {
        note('changed', t.name, `FOREIGN KEY (${fk.columns.join(', ')})`, `The source has this foreign key to ${m.to.name} more than once; kept once.`);
        continue;
      }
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
    const fkOf = new Map<string, { fkOf: { relationship: string; attr?: string }; keyType: string }>();
    for (const c of t.columns) {
      if (generated.has(c.name)) continue;
      // Of several FKs, the one that leads to the key's first holder, so that all of them trace back to it.
      const { via } = roots(self.node(c.name));
      const link = fks.find((x) => [...x.m.colFor].some(([k, col]) => col === c.name && x.m.to.node(k) === via));
      if (!link) continue;
      const key = [...link.m.colFor].find(([k, col]) => col === c.name && link.m.to.node(k) === via)![0];
      const attr = link.m.to.attrOf.get(key);
      fkOf.set(c.name, { fkOf: { relationship: link.id, ...(attr !== undefined && { attr }) }, keyType: keyType(link.m.to, key) });
    }
    const declaredBy = new Map([...fkOf].map(([c, x]) => [c, x.fkOf.relationship]));
    objectOps.push({ op: 'addObject', id: self.objectId, name: humanize(t.name), layers: ['logical'], ...(t.comment !== undefined && { fields: { description: t.comment } }) });

    const columns: { attr: string; physicalName?: string; physicalType?: string }[] = [];
    for (const c of t.columns) {
      if (generated.has(c.name)) continue;
      const name = humanize(c.name);
      const id = self.attrOf.get(c.name)!;
      const fk = fkOf.get(c.name);
      const { base, logicalType, sizes, physical } = typed(c.type, settings);
      if (!TYPES[base] || APPROXIMATE.has(base)) note('changed', t.name, `${c.name} ${c.type}`, `No exact logical type; imported as ${logicalType}, and the column keeps its original type.`);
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
            note('lost', t.name, `CHECK (${ck.expr})`, 'The IN list repeats a value; no value list proposed.');
          } else {
            const key = JSON.stringify([name, ck.in]);
            if (!vvls.has(key)) {
              const vvl = newId('vvl', name);
              vvls.set(key, vvl);
              vvlOps.push({ op: 'addVvl', id: vvl, name, values: ck.in.map((code) => ({ code })) });
              note('proposed', t.name, `CHECK (${ck.expr})`, `Proposed the value list ${name}; review its labels.`);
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
      const fkColumns = pins('from', m, id, declaredBy);
      if (fkColumns.length) relOps.push({ op: 'setPhysicalization', target: id, physicalization: { params: { fkColumns } } } as ModelOp);
    }
  }

  for (const t of bridges) {
    // The link table's key is its from columns, then its to columns.
    const at = (fk: IrForeignKey): number => Math.min(...fk.columns.map((c) => t.primaryKey!.columns.indexOf(c)));
    const [a, b] = [...t.foreignKeys].sort((x, y) => at(x) - at(y)).map((fk) => fkMap(t, fk));
    if (typeof a === 'string' || typeof b === 'string') {
      note('lost', t.name, 'bridge table', `Not imported: ${typeof a === 'string' ? a : b}`);
      continue;
    }
    const name = humanize(t.name);
    const id = newId('rel', name);
    relOps.push({ op: 'addRelationship', id, name, from: a!.to.objectId, to: b!.to.objectId, cardinality: 'M:N', ...(t.comment !== undefined && { description: t.comment }) });
    const fkColumns = [...pins('from', a!, id), ...pins('to', b!, id)];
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

/** The key column a column's value first comes from, and the referenced column on the way there (none for the holder itself). */
type KeyRoots = (node: string) => { root: string; via?: string };

/**
 * A column in several FKs can only be one column when all of them lead back to the same key, as physicalize requires
 * (D75). Marks the FKs that break this as lost, and returns where each column's value comes from. In a loop of keys
 * nothing holds the value first, so its smallest column stands for it.
 */
function keyRoots(tables: readonly { node: (column: string) => string; links: FkLink[] }[]): KeyRoots {
  for (;;) {
    const refs = new Map<string, { to: string; link: FkLink }[]>();
    for (const { node, links } of tables) {
      for (const link of links) {
        if (typeof link.m === 'string') continue;
        for (const [k, c] of link.m.colFor) refs.set(node(c), [...(refs.get(node(c)) ?? []), { to: link.m.to.node(k), link }]);
      }
    }
    /** Every column `from` leads to, itself included, nearest first. */
    const reach = (from: string): Set<string> => {
      const seen = new Set([from]);
      for (const n of seen) for (const { to } of refs.get(n) ?? []) seen.add(to);
      return seen;
    };
    const rootOf = (n: string): string | undefined => {
      const all = [...reach(n)].sort();
      return all.find((x) => all.every((y) => reach(y).has(x)));
    };
    const clashes = [...refs].filter(([n, to]) => to.length > 1 && rootOf(n) === undefined);
    // Where the FKs really meet: the columns they reference are fine by themselves.
    const [, meet] = clashes.find(([, to]) => to.every((x) => rootOf(x.to) !== undefined)) ?? clashes[0] ?? [];
    if (meet) {
      const { link } = meet.find((x) => rootOf(x.to) !== rootOf(meet[0]!.to)) ?? meet.at(-1)!;
      link.m = 'It shares a column with another foreign key that leads to a different key; the columns are kept, without this foreign key.';
      continue;
    }
    return (n) => {
      const root = rootOf(n)!;
      const steps = (from: string): number => {
        let [depth, level] = [0, new Set([from])];
        for (; !level.has(root); depth++) level = new Set([...level].flatMap((x) => (refs.get(x) ?? []).map((y) => y.to)));
        return depth;
      };
      const via = (refs.get(n) ?? []).map((x) => ({ to: x.to, steps: steps(x.to) })).sort((a, b) => a.steps - b.steps)[0]?.to;
      return { root, ...(via !== undefined && { via }) };
    };
  }
}

/** Follows the `fkOf` declarations of a table already in the model to the column that first holds the value. */
function existingOrigin(model: ModelDoc, table: ModelDoc['physical'][number], column: ModelDoc['physical'][number]['columns'][number]): string {
  const seen: string[] = [];
  for (let [t, c] = [table, column]; ; ) {
    const key = `${t.id}.${c.id}`;
    if (seen.includes(key)) return seen.slice(seen.indexOf(key)).sort()[0]!;
    seen.push(key);
    const rel = model.objects.flatMap((o) => o.attributes).find((a) => a.id === c.realizes)?.fkOf?.relationship;
    const fk = rel === undefined ? undefined : t.foreignKeys?.find((f) => f.realizes === rel && f.columns.includes(c.id));
    if (!fk) return key;
    const id = fk.references.columns[fk.columns.indexOf(c.id)]!;
    const to = model.physical.find((x) => x.id === fk.references.table);
    const next = to?.columns.find((x) => x.id === id);
    if (!to || !next) return `${fk.references.table}.${id}`; // in another model
    [t, c] = [to, next];
  }
}

/** One plain sentence about a table that differs from its source. */
interface Finding {
  category: 'lost' | 'changed';
  text: string;
  /** Only names or order differ: counted under this label instead of listed. */
  harmless?: string;
  /** The `item` of the unmapped entry that already reports this loss. */
  source?: string;
}

/** What `stc import` and the extension report: the residual items, and the whole report as plain text. */
export interface ImportReport {
  residuals: ImportReportItem[];
  /** A summary line, then one line per item under Lost, Changed and Proposed; empty for an exact import. */
  lines: string[];
}

/** The residuals of `reportImport` only. */
export const verifyImport = (ir: ImportIR, model: ModelDoc, registry?: RegistryView): ImportReportItem[] => reportImport(ir, [], model, registry).residuals;

/**
 * Residuals (ARCHITECTURE flow E): compiles the physicalized `model` with ddl-databricks, parses it back and reports
 * every way a source table differs from what the model regenerates. No residuals means the import round-trips exactly.
 * `unmapped` is the plan's; a loss it already explains is not repeated in `lines`.
 */
export function reportImport(ir: ImportIR, unmapped: readonly ImportReportItem[], model: ModelDoc, registry?: RegistryView): ImportReport {
  const options = {}; // the model's own settings, like the user's next compile
  const refused = (ddlDatabricks.check?.(model, registry, options) ?? []).find((d) => d.severity === 'error');
  if (refused) {
    const residuals: ImportReportItem[] = [{ category: 'lost', item: 'verification', message: `Not verified: ${refused.message}` }];
    return { residuals, lines: reportLines([...unmapped, ...residuals], []) };
  }
  const out = parseDatabricksDdl(ddlDatabricks.compile(model, registry, options)[0]!.content);
  const residuals: ImportReportItem[] = [];
  const found: (Finding & { table: string })[] = [];
  for (const src of ir.tables) {
    const gen = out.tables.find((x) => x.name === src.name);
    const differs = (item: string, a: unknown, b: unknown, findings: Finding[]): void => {
      if (json(a) === json(b)) return;
      if (!findings.length) findings = [{ category: 'changed', text: `Different ${item}.` }];
      residuals.push({ category: findings.some((f) => f.category === 'lost') ? 'lost' : 'changed', table: src.name, item, message: `Source ${json(a)}; regenerated ${json(b)}.` });
      found.push(...findings.map((f) => ({ ...f, table: src.name })));
    };
    if (!gen) {
      residuals.push({ category: 'lost', table: src.name, item: 'table', message: 'Not regenerated by the model.' });
      found.push({ category: 'lost', table: src.name, text: 'The table is missing from the model.', source: 'bridge table' });
      continue;
    }
    const [from, to] = [[src.catalog ?? gen.catalog, src.schema ?? gen.schema], [gen.catalog, gen.schema]];
    differs('schema', from, to, [{ category: 'changed', text: `The table moves from ${from.join('.')} to ${to.join('.')}.` }]);
    for (const c of src.columns) {
      const g = gen.columns.find((x) => x.name === c.name);
      differs(`column ${c.name}`, { ...c, type: c.type.replace(/\s+/g, '').toUpperCase() }, g && { ...g, type: g.type.replace(/\s+/g, '').toUpperCase() }, columnFindings(c, g));
    }
    for (const g of gen.columns) if (!src.columns.some((c) => c.name === g.name)) differs(`column ${g.name}`, undefined, g, [{ category: 'changed', text: `Column ${g.name} is added.` }]);
    const order = (cols: { name: string }[], other: { name: string }[]): string[] => cols.map((c) => c.name).filter((n) => other.some((o) => o.name === n));
    differs('column order', order(src.columns, gen.columns), order(gen.columns, src.columns), [{ category: 'changed', text: '', harmless: 'table(s) with reordered columns' }]);
    differs('primary key', src.primaryKey, gen.primaryKey, listFindings('PRIMARY KEY', src.primaryKey?.columns, gen.primaryKey?.columns));
    const fk = (f: IrForeignKey) => ({ ...f, references: { name: f.references.name, columns: f.references.columns } });
    differs('foreign keys', sorted(src.foreignKeys.map(fk)), sorted(gen.foreignKeys.map(fk)), fkFindings(src.foreignKeys, gen.foreignKeys));
    const ck = (c: IrCheck) => (c.column !== undefined ? { ...c, expr: undefined } : { name: c.name, expr: oneLine(c.expr) });
    differs('checks', sorted(src.checks.map(ck)), sorted(gen.checks.map(ck)), checkFindings(src.checks, gen.checks));
    differs('partitioned by', src.partitionBy, gen.partitionBy, listFindings('PARTITIONED BY', src.partitionBy, gen.partitionBy));
    differs('cluster by', src.clusterBy, gen.clusterBy, listFindings('CLUSTER BY', src.clusterBy, gen.clusterBy));
    differs('comment', src.comment, gen.comment, [commentFinding('The table comment', src.comment, gen.comment)]);
    differs('table properties', src.tableProperties, gen.tableProperties, propertyFindings(src.tableProperties ?? [], gen.tableProperties ?? []));
  }
  // The plan says why something was lost, so its entry wins; with fewer entries than losses, every loss is listed.
  const listed = found.filter(
    (f) =>
      f.source === undefined ||
      unmapped.filter((u) => u.category === 'lost' && u.table === f.table && u.item === f.source).length < found.filter((x) => x.table === f.table && x.source === f.source).length,
  );
  return { residuals, lines: reportLines(unmapped, listed) };
}

const json = (v: unknown): string => JSON.stringify(v) ?? 'none';
const sorted = <T>(xs: readonly T[]): T[] => xs.map((x) => [json(x), x] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, x]) => x);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ');
const RENAMED: Finding = { category: 'changed', text: '', harmless: 'renamed constraint(s)' };

function reportLines(items: readonly ImportReportItem[], findings: readonly (Finding & { table: string })[]): string[] {
  const harmless = new Map<string, number>();
  for (const { harmless: h } of findings) if (h !== undefined) harmless.set(h, (harmless.get(h) ?? 0) + 1);
  const short = (s: string): string => (s.length > 200 ? `${s.slice(0, 197)}...` : s);
  const group = (category: ImportReportItem['category']): string[] => [
    ...items.filter((u) => u.category === category).map((u) => `  ${u.table !== undefined ? `${u.table}: ` : ''}${short(oneLine(u.item))}: ${u.message}`),
    ...findings.filter((f) => f.category === category && f.harmless === undefined).map((f) => `  ${f.table}: ${f.text}`),
  ];
  const [lost, changed, proposed] = [group('lost'), group('changed'), group('proposed')];
  const count = [...harmless.values()].reduce((a, b) => a + b, 0);
  if (!lost.length && !changed.length && !proposed.length && !count) return [];
  return [
    `${lost.length} lost, ${changed.length} changed, ${proposed.length} proposed, ${count} harmless difference(s).`,
    ...(lost.length ? ['Lost:', ...lost] : []),
    ...(changed.length ? ['Changed:', ...changed] : []),
    ...(proposed.length ? ['Proposed, please review:', ...proposed] : []),
    ...(count ? [`Harmless (only names or order differ): ${[...harmless].map(([what, n]) => `${n} ${what}`).join(', ')}.`] : []),
  ];
}

const commentFinding = (what: string, a: string | undefined, b: string | undefined): Finding =>
  b === undefined ? { category: 'lost', text: `${what} is missing.` } : { category: 'changed', text: `${what} is ${a === undefined ? 'added' : 'different'}.` };

function columnFindings(c: IrColumn, g: IrColumn | undefined): Finding[] {
  if (!g) return [{ category: 'lost', text: `Column ${c.name} is missing.` }];
  return [
    ...(sameType(c.type, g.type) ? [] : [{ category: 'changed' as const, text: `Column ${c.name} changes type from ${c.type} to ${g.type}.` }]),
    ...(c.notNull === g.notNull ? [] : [{ category: 'changed' as const, text: `Column ${c.name} ${g.notNull ? 'no longer allows' : 'now allows'} NULL.` }]),
    ...(c.comment === g.comment ? [] : [commentFinding(`The comment on column ${c.name}`, c.comment, g.comment)]),
  ];
}

/** A column list whose order matters; when the lists are the same, only the constraint name differs. */
function listFindings(what: string, a: string[] | undefined, b: string[] | undefined): Finding[] {
  if (json(a) === json(b)) return [RENAMED];
  if (!a) return [{ category: 'changed', text: `${what} (${b!.join(', ')}) is added.` }];
  const source = `${what} (${a.join(', ')})`;
  if (!b) return [{ category: 'lost', text: `${source} is missing.`, source }];
  return [{ category: a.some((c) => !b.includes(c)) ? 'lost' : 'changed', text: `${source} becomes (${b.join(', ')}).` }];
}

function fkFindings(src: readonly IrForeignKey[], gen: readonly IrForeignKey[]): Finding[] {
  const same = (a: IrForeignKey) => (b: IrForeignKey): boolean => a.references.name === b.references.name && json(sorted(a.columns)) === json(sorted(b.columns));
  const pairs = (x: IrForeignKey, refs: readonly string[]): string => json(sorted(x.columns.map((c, k) => [c, refs[k]])));
  const exact = (a: IrForeignKey) => (b: IrForeignKey): boolean => same(a)(b) && pairs(a, (a.references.columns.length ? a : b).references.columns) === pairs(b, b.references.columns);
  const label = (f: IrForeignKey): string => `FOREIGN KEY (${f.columns.join(', ')})`;
  const target = (f: IrForeignKey): string => `${f.references.name}${f.references.columns.length ? ` (${f.references.columns.join(', ')})` : ''}`;
  return [
    ...src.flatMap((f): Finding[] => {
      // Two links may use the same columns in another order: exact matches first, and one that belongs to another FK is not this one.
      const g = gen.find(exact(f)) ?? gen.filter(same(f)).find((x) => !src.some((o) => exact(o)(x)));
      if (!g) return [{ category: 'lost', text: `${label(f)} to ${target(f)} is missing.`, source: label(f) }];
      if (!exact(f)(g)) return [{ category: 'changed', text: `${label(f)} to ${target(f)} becomes ${label(g)} to ${target(g)}.` }];
      if (json(f.columns) !== json(g.columns)) return [{ category: 'changed', text: '', harmless: 'foreign key(s) with reordered columns' }];
      if (f.name !== g.name) return [RENAMED];
      return f.references.columns.length ? [] : [{ category: 'changed', text: '', harmless: 'foreign key(s) that now name the referenced columns' }];
    }),
    ...gen.filter((g) => !src.some(same(g))).map((g): Finding => ({ category: 'changed', text: `${label(g)} to ${target(g)} is added.` })),
  ];
}

function checkFindings(src: readonly IrCheck[], gen: readonly IrCheck[]): Finding[] {
  /** `b` has every rule of `a`: the model joins one column's list and bounds into one CHECK. */
  const keeps = (a: IrCheck) => (b: IrCheck): boolean =>
    a.column === undefined ? oneLine(a.expr) === oneLine(b.expr) : a.column === b.column && (['in', 'min', 'max'] as const).every((k) => a[k] === undefined || json(a[k]) === json(b[k]));
  return [
    ...src.flatMap((c): Finding[] => {
      const source = `CHECK (${c.expr})`;
      const g = gen.find(keeps(c));
      if (!g) return [{ category: 'lost', text: `${oneLine(source)} is missing.`, source }];
      if (c.column !== undefined && c.orNull !== g.orNull) return [{ category: 'changed', text: `${oneLine(source)} ${g.orNull ? 'now accepts' : 'no longer accepts'} NULL.` }];
      return c.name === g.name ? [] : [RENAMED];
    }),
    ...gen
      .filter((g) => !src.some((c) => (g.column === undefined ? keeps(g)(c) : c.column === g.column)))
      .map((g): Finding => ({ category: 'changed', text: `CHECK (${oneLine(g.expr)}) is added.` })),
  ];
}

type Property = NonNullable<IrTable['tableProperties']>[number];
function propertyFindings(src: readonly Property[], gen: readonly Property[]): Finding[] {
  const findings = [
    ...src.flatMap((p): Finding[] => {
      const g = gen.find((x) => x.key === p.key);
      if (!g) return [{ category: 'lost', text: `Table property ${p.key} is missing.` }];
      return g.value === p.value ? [] : [{ category: 'changed', text: `Table property ${p.key} changes from ${p.value} to ${g.value}.` }];
    }),
    ...gen.filter((g) => !src.some((p) => p.key === g.key)).map((g): Finding => ({ category: 'changed', text: `Table property ${g.key} is added.` })),
  ];
  return findings.length ? findings : [{ category: 'changed', text: '', harmless: 'table(s) with reordered properties' }];
}
