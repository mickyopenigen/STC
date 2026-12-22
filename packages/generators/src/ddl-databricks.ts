import { diag, diff, modelKind, parseRef, withDiagnosticLevels, type Diagnostic, type RegistryView } from '@stc/core';
import type { Attribute, ModelDoc, NamingStandard, PhysicalObject, Vvl } from '@stc/schema';
import type { Artifact, CompileTarget } from './index.js';

export interface DdlDatabricksOptions {
  mode?: 'create' | 'alter';
  /** alter: the deployed version of this model; the CLI loads `--from <git-ref|file>` into it. */
  from?: ModelDoc;
  /** alter: emit drops, non-widening type changes and re-partitioning instead of refusing them. */
  allowDestructive?: boolean;
  /** Unity Catalog catalog; default `main`. */
  catalog?: string;
  /** Schema for this model's tables; default the model ID. Other models' tables use their model ID. */
  schema?: string;
  /** Emit CHECK constraints from VVLs and min/max. */
  checks?: boolean;
}

const VERSION = '0.1.0';

/** Backtick-quoted identifier, so reserved words and pinned names stay valid. */
const q = (name: string): string => '`' + name.replace(/`/g, '``') + '`';
/** Spark SQL string literal: backslash escapes, and `''` would concatenate, so escape `'` as `\'`. */
const lit = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
const value = (v: number | string): string => (typeof v === 'number' ? String(v) : lit(v));

/**
 * Physical-layer Databricks DDL. create: one file per table plus an ordered deploy.sql. alter (D69): alter.expand.sql
 * and alter.contract.sql taking the `from` version to this one, refusing destructive changes unless `allowDestructive`;
 * the team fills new NOT NULL columns between the two (ALTER_NEEDS_BACKFILL).
 */
export const ddlDatabricks: CompileTarget<DdlDatabricksOptions> = {
  id: 'ddl-databricks',
  kind: 'ddl',
  version: VERSION,
  optionsSchema: {
    type: 'object',
    properties: {
      mode: { enum: ['create', 'alter'], default: 'create' },
      from: { type: 'string', minLength: 1, description: 'alter: git ref or model file of the deployed version.' },
      allowDestructive: { type: 'boolean', default: false },
      catalog: { type: 'string', minLength: 1, default: 'main' },
      schema: { type: 'string', minLength: 1 },
      checks: { type: 'boolean', default: false },
    },
    additionalProperties: false,
    if: { properties: { mode: { const: 'alter' } }, required: ['mode'] },
    then: { required: ['from'] },
  },

  check(model, registry, options) {
    const diags = registry ? [] : [...unresolvable(model, options), ...(options.from ? unresolvable(options.from, options) : [])];
    if (diags.length || options.mode !== 'alter' || !options.from) return diags;
    const r = alter(options.from, model, registry, options);
    return withDiagnosticLevels(model.settings.diagnostics, [...(options.allowDestructive ? [] : r.refusals), ...r.backfill]);
  },

  compile(model, registry, options) {
    if (options.mode === 'alter') {
      if (!options.from) throw new Error('ddl-databricks: alter mode needs options.from.');
      const r = alter(options.from, model, registry, options);
      return [
        sql(model, 'alter.expand.sql', ', alter mode, expand step: run first', r.expand),
        sql(model, 'alter.contract.sql', ', alter mode, contract step: run after alter.expand.sql and the fill of new NOT NULL columns', r.contract),
      ];
    }
    const tables = render(model, registry, options);
    const fks = (x: Table): string[] => [...x.fks.map((c) => addCon(x.full, c)), ...x.omitted];
    // FKs last in deploy.sql so every referenced table already exists, whatever the order or cycles.
    return [
      sql(model, 'deploy.sql', '', [...tables.flatMap(createOf), ...tables.flatMap(fks)]),
      ...tables.map((x) => sql(model, `tables/${x.t.id}.sql`, `, table ${x.t.id}`, [...createOf(x), ...fks(x)])),
    ];
  },
};

/** Cross-model table and VVL names cannot be resolved without a registry; refuse rather than guess. */
function unresolvable(model: ModelDoc, options: DdlDatabricksOptions): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const refuse = (path: string, objectId: string, ref: string): void => {
    diags.push({ code: 'REF_CROSS_UNCHECKED', severity: 'error', path, objectId, message: `${ref} needs the registry to compile.`, hint: 'Pass --registry.' });
  };
  model.physical.forEach((t, i) =>
    (t.foreignKeys ?? []).forEach((fk, j) => {
      if (parseRef(fk.references.table).modelId) refuse(`/physical/${i}/foreignKeys/${j}/references/table`, t.id, fk.references.table);
    }),
  );
  if (options.checks)
    model.objects.forEach((o, i) =>
      o.attributes.forEach((a, j) => {
        if (a.vvlRef && parseRef(a.vvlRef).modelId) refuse(`/objects/${i}/attributes/${j}/vvlRef`, a.id, a.vvlRef);
      }),
    );
  return diags;
}

interface Con {
  name: string;
  body: string;
}
/** One physical table, rendered: everything create and alter mode emit for it. */
interface Table {
  t: PhysicalObject;
  full: string;
  comment: string | undefined;
  /** Column definitions and comments, by column ID; `loose` drops NOT NULL, for ADD COLUMN on an existing table. */
  defs: Map<string, string>;
  loose: Map<string, string>;
  comments: Map<string, string | undefined>;
  pk: Con | undefined;
  checks: Con[];
  fks: Con[];
  /** SQL comments for FKs left out because they do not reference the target's primary key (Unity Catalog would reject them). */
  omitted: string[];
}

function render(model: ModelDoc, registry: RegistryView | undefined, options: DdlDatabricksOptions): Table[] {
  const catalog = options.catalog ?? 'main';
  const local = [...model.objects, ...model.relationships, ...model.vvls, ...model.physical, ...model.objects.flatMap((o) => o.attributes)];
  const resolve = (ref: string): unknown => {
    const { modelId, id } = parseRef(ref);
    // Registry links (lnk_) live in the registry; without one a bridge table just has no comment.
    if (!modelId && !id.startsWith('lnk_')) return local.find((x) => x.id === id);
    const r = registry?.resolve(ref, model.model.id);
    if (r?.ok) return r.entity;
    if (modelId) throw new Error(`ddl-databricks: cannot resolve ${ref}; check() should have refused.`);
    return undefined;
  };
  const tableName = (ref: string): string => {
    const m = parseRef(ref).modelId;
    return [catalog, m && m !== model.model.id ? m : (options.schema ?? model.model.id), (resolve(ref) as PhysicalObject).name].map(q).join('.');
  };
  const description = (ref: string | undefined): string | undefined => (ref ? (resolve(ref) as { description?: string } | undefined)?.description : undefined);

  return model.physical.map((t) => {
    const comments = new Map(t.columns.map((c) => [c.id, description(c.realizes)]));
    const def = (c: PhysicalObject['columns'][number], nullable: boolean): [string, string] => {
      const comment = comments.get(c.id);
      return [c.id, `${q(c.name)} ${c.physicalType}${nullable ? '' : ' NOT NULL'}${comment ? ` COMMENT ${lit(comment)}` : ''}`];
    };
    const defs = new Map(t.columns.map((c) => def(c, c.nullable)));
    const loose = new Map(t.columns.map((c) => def(c, true)));
    const checks: Con[] = [];
    if (options.checks)
      for (const c of t.columns) {
        const a = c.realizes ? (resolve(c.realizes) as Attribute | undefined) : undefined;
        if (!a) continue;
        const conds: string[] = [];
        if (a.vvlRef) conds.push(`${q(c.name)} IN (${(resolve(a.vvlRef) as Vvl).values.map((v) => lit(v.code)).join(', ')})`);
        if (a.min !== undefined) conds.push(`${q(c.name)} >= ${value(a.min)}`);
        if (a.max !== undefined) conds.push(`${q(c.name)} <= ${value(a.max)}`);
        if (conds.length) checks.push({ name: `${t.name}_${c.name}_ck`, body: `CHECK (${conds.join(' AND ')})` });
      }
    const fks: Con[] = [];
    const omitted: string[] = [];
    for (const fk of t.foreignKeys ?? []) {
      const target = resolve(fk.references.table) as PhysicalObject;
      const refIds = fk.references.columns.map((r) => parseRef(r).id);
      const refCols = refIds.map((id) => q(target.columns.find((c) => c.id === id)!.name)).join(', ');
      const name = `${t.name}_${fk.columns.map((id) => t.columns.find((c) => c.id === id)!.name).join('_')}_fk`;
      const pk = target.primaryKey ?? [];
      // e.g. fkReferences: businessKey onto a surrogate-keyed table, or an scd2 table keyed by its key attributes + valid-from.
      if (refIds.length !== pk.length || !refIds.every((id) => pk.includes(id)))
        omitted.push(`-- FK ${name} to ${tableName(fk.references.table)} (${refCols}) omitted: referenced columns are not its primary key.`);
      else fks.push({ name, body: `FOREIGN KEY (${cols(t, fk.columns)}) REFERENCES ${tableName(fk.references.table)} (${refCols})` });
    }
    const pk = t.primaryKey?.length ? { name: `${t.name}_pk`, body: `PRIMARY KEY (${cols(t, t.primaryKey)})` } : undefined;
    return { t, full: tableName(t.id), comment: description(t.realizes[0]), defs, loose, comments, pk, checks, fks, omitted };
  });
}

const cols = (t: PhysicalObject, ids: readonly string[]): string => ids.map((id) => q(t.columns.find((c) => c.id === id)!.name)).join(', ');
const addCon = (full: string, c: Con): string => `ALTER TABLE ${full} ADD CONSTRAINT ${q(c.name)} ${c.body};`;

/** CREATE TABLE plus its CHECKs; FKs are separate so they can run after every table exists. */
function createOf(x: Table): string[] {
  const { t } = x;
  const lines = t.columns.map((c) => `  ${x.defs.get(c.id)}`);
  if (x.pk) lines.push(`  CONSTRAINT ${q(x.pk.name)} ${x.pk.body}`);
  const create =
    [
      `CREATE TABLE ${x.full} (`,
      lines.join(',\n'),
      ')',
      'USING DELTA',
      ...(t.partitionBy?.length ? [`PARTITIONED BY (${cols(t, t.partitionBy)})`] : []),
      ...(t.clusterBy?.length ? [`CLUSTER BY (${cols(t, t.clusterBy)})`] : []),
      ...(x.comment ? [`COMMENT ${lit(x.comment)}`] : []),
      ...(t.tableProperties?.length ? [`TBLPROPERTIES (${t.tableProperties.map((p) => `${lit(p.key)} = ${lit(p.value)}`).join(', ')})`] : []),
    ].join('\n') + ';';
  return [create, ...x.checks.map((c) => addCon(x.full, c))];
}

function sql(model: ModelDoc, path: string, what: string, statements: string[]): Artifact {
  const header = `-- Generated by STC ddl-databricks ${VERSION} from model '${model.model.id}'${what}. Do not edit; change the model and recompile.\n`;
  return { path, mediaType: 'application/sql', content: header + statements.map((s) => `\n${s}\n`).join('') };
}

const INTS = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT'];
const DECIMAL = /^DECIMAL\((\d+),(\d+)\)$/;
/** Delta type widening (ALTER COLUMN TYPE keeps the data); any other type change narrows or is incompatible. */
function widens(from: string, to: string): boolean {
  const [a, b] = [from.replace(/\s/g, '').toUpperCase(), to.replace(/\s/g, '').toUpperCase()];
  if (INTS.includes(a) && INTS.includes(b)) return INTS.indexOf(b) > INTS.indexOf(a);
  if ((a === 'FLOAT' && b === 'DOUBLE') || (a === 'DATE' && b === 'TIMESTAMP_NTZ')) return true;
  const [da, db] = [DECIMAL.exec(a), DECIMAL.exec(b)];
  // Scale and integer digits may each only grow.
  return !!da && !!db && a !== b && Number(db[2]) >= Number(da[2]) && Number(db[1]) - Number(db[2]) >= Number(da[1]) - Number(da[2]);
}

/** `<name>_new`, then `_new2`, `_new3`...: cut to maxLength, never reserved or taken (Databricks names ignore case). */
function tempName(name: string, taken: Set<string>, ns: NamingStandard = {}): string {
  for (let i = 1; ; i++) {
    const sfx = `_new${i > 1 ? i : ''}`;
    const t = (ns.maxLength === undefined ? name : name.slice(0, Math.max(0, ns.maxLength - sfx.length)).replace(/_+$/, '')) + sfx;
    if (!taken.has(t.toLowerCase()) && !(ns.reservedWords ?? []).some((w) => w.toLowerCase() === t.toLowerCase())) return t;
  }
}

/**
 * ALTER statements taking the deployed `from` version to `model`, driven by core's semantic diff of the physical
 * section, split expand/contract (D69). Comments and constraints derive from the logical layer too, so they are
 * compared as rendered. expand must run on a populated table, so it never tightens or drops a column: renames, dropped
 * FKs, column and table changes (new columns nullable), new tables. contract runs after the team's fill: SET NOT NULL
 * on new columns, then on existing ones, dropped and re-added constraints, destructive drops, then new FKs (last, so
 * every referenced table and key exists). A non-widening type change adds the new column in expand (under a temporary
 * name while an old column holds its name) and drops the old one in contract, so the team can fill the new one from it.
 */
function alter(
  from: ModelDoc,
  model: ModelDoc,
  registry: RegistryView | undefined,
  options: DdlDatabricksOptions,
): { expand: string[]; contract: string[]; refusals: Diagnostic[]; backfill: Diagnostic[] } {
  const before = new Map(render(from, registry, options).map((x) => [x.t.id, x]));
  const tables = render(model, registry, options);
  const after = new Map(tables.map((x) => [x.t.id, x]));
  const changes = diff(from, model, modelKind).filter((c) => c.section === 'physical');
  // Delta cannot re-partition in place.
  const recreate = new Set(changes.filter((c) => c.entity === 'physicalObject' && c.fields?.some((f) => f.path === '/partitionBy')).map((c) => c.id));
  const surviving = (id: string): boolean => before.has(id) && after.has(id) && !recreate.has(id);
  const column = (x: Table, id: string): PhysicalObject['columns'][number] => x.t.columns.find((c) => c.id === id)!;

  const refusals: Diagnostic[] = [];
  const refuse = (objectId: string, message: string): void => {
    refusals.push(diag('DDL_DESTRUCTIVE_CHANGE', '/physical', objectId, message, 'Review the data impact, then pass --allow-destructive to emit it.'));
  };
  const renames: string[] = [], dropFks: string[] = [], alters: string[] = [], creates: string[] = [];
  const fills: string[] = [], tightens: string[] = [], dropCons: string[] = [], addCons: string[] = [], destructive: string[] = [], addFks: string[] = [];
  const retypes: string[] = [];
  const unfilled: { table: string; column: string }[] = [];
  /** Per table, lower-cased names a temporary column must avoid; retyped column IDs skip the comment pass. */
  const taken = new Map<string, Set<string>>();
  const retyped = new Set<string>();
  const setNotNull = (x: Table, name: string): string => `ALTER TABLE ${x.full} ALTER COLUMN ${q(name)} SET NOT NULL;`;
  const constraints = (xs: Con[], ys: Con[], full: string, drop: string[], add: string[]): void => {
    const key = (c: Con): string => `${c.name}\u0000${c.body}`;
    const [ka, kb] = [new Set(xs.map(key)), new Set(ys.map(key))];
    for (const x of xs) if (!kb.has(key(x))) drop.push(`ALTER TABLE ${full} DROP CONSTRAINT ${q(x.name)};`);
    for (const y of ys) if (!ka.has(key(y))) add.push(addCon(full, y));
  };

  for (const c of changes) {
    if (c.entity === 'physicalObject') {
      const [a, b] = [before.get(c.id), after.get(c.id)];
      if (a && !surviving(c.id)) {
        refuse(c.id, recreate.has(c.id) ? `Table ${a.full} changes its partitioning, so it would be dropped and recreated.` : `Table ${a.full} would be dropped.`);
        destructive.push(`DROP TABLE ${a.full};`);
      }
      if (b && !surviving(c.id)) {
        // A recreated table can only be created after its drop; a new one is empty, so its NOT NULLs can go in expand.
        (a ? destructive : creates).push(...createOf(b));
        addFks.push(...b.fks.map((f) => addCon(b.full, f)), ...b.omitted);
      }
      if (!a || !b || !surviving(c.id) || c.kind !== 'changed') continue;
      for (const f of c.fields ?? []) {
        if (f.path === '/name') renames.push(`ALTER TABLE ${a.full} RENAME TO ${b.full};`);
        else if (f.path === '/clusterBy') alters.push(`ALTER TABLE ${b.full} CLUSTER BY ${b.t.clusterBy?.length ? `(${cols(b.t, b.t.clusterBy)})` : 'NONE'};`);
        else if (f.path === '/tableProperties') {
          const kv = (x: Table): Map<string, string> => new Map((x.t.tableProperties ?? []).map((p) => [p.key, p.value]));
          const [pa, pb] = [kv(a), kv(b)];
          const unset = [...pa.keys()].filter((k) => !pb.has(k));
          const set = [...pb].filter(([k, v]) => pa.get(k) !== v);
          // Valid Databricks SQL that sqlglot 30.40 cannot parse, so no golden covers it.
          if (unset.length) alters.push(`ALTER TABLE ${b.full} UNSET TBLPROPERTIES (${unset.map(lit).join(', ')});`);
          if (set.length) alters.push(`ALTER TABLE ${b.full} SET TBLPROPERTIES (${set.map(([k, v]) => `${lit(k)} = ${lit(v)}`).join(', ')});`);
        }
      }
    } else if (c.entity === 'physicalColumn') {
      // A column that moved between tables is dropped from the old one and added to the new one.
      const oldParent = c.kind === 'moved' ? String(c.fields![0]!.before) : c.parentId!;
      const [a, b] = [before.get(oldParent), after.get(c.parentId!)];
      if ((c.kind === 'removed' || c.kind === 'moved') && surviving(oldParent)) {
        const name = column(a!, c.id).name;
        refuse(c.id, `Column ${name} of ${a!.full} would be dropped.`);
        destructive.push(`ALTER TABLE ${after.get(oldParent)!.full} DROP COLUMN ${q(name)};`);
      }
      if (!b || !surviving(c.parentId!)) continue;
      // Delta rejects NOT NULL in ADD COLUMN and existing rows read a new column as NULL: add it nullable, the team fills it, contract sets NOT NULL.
      if (c.kind === 'added' || c.kind === 'moved') {
        const y = column(b, c.id);
        alters.push(`ALTER TABLE ${b.full} ADD COLUMN ${b.loose.get(c.id)};`);
        if (!y.nullable) {
          fills.push(setNotNull(b, y.name));
          unfilled.push({ table: b.t.name, column: y.name });
        }
      }
      if (c.kind !== 'changed') continue;
      const [x, y] = [column(a!, c.id), column(b, c.id)];
      if (x.physicalType !== y.physicalType && !widens(x.physicalType, y.physicalType)) {
        refuse(c.id, `Column ${y.name} of ${b.full} changes type ${x.physicalType} -> ${y.physicalType}, which is not a widening, so it would be dropped and re-added.`);
        // The old column keeps its name until contract, so the new one needs a temporary name while an old column holds its own.
        const names = taken.get(b.t.id) ?? new Set([...a!.t.columns, ...b.t.columns].map((o) => o.name.toLowerCase()));
        taken.set(b.t.id, names);
        const clash = a!.t.columns.some((o) => o.name.toLowerCase() === y.name.toLowerCase());
        const name = clash ? tempName(y.name, names, model.settings.namingStandard) : y.name;
        names.add(name.toLowerCase());
        retyped.add(c.id);
        alters.push(`ALTER TABLE ${b.full} ADD COLUMN ${q(name)}${b.loose.get(c.id)!.slice(q(y.name).length)};`);
        destructive.push(`ALTER TABLE ${b.full} DROP COLUMN ${q(x.name)};`);
        if (clash) retypes.push(`ALTER TABLE ${b.full} RENAME COLUMN ${q(name)} TO ${q(y.name)};`);
        if (!y.nullable) {
          retypes.push(setNotNull(b, y.name));
          unfilled.push({ table: b.t.name, column: name });
        }
        continue;
      }
      if (x.name !== y.name) renames.push(`ALTER TABLE ${b.full} RENAME COLUMN ${q(x.name)} TO ${q(y.name)};`);
      if (x.physicalType !== y.physicalType) alters.push(`ALTER TABLE ${b.full} ALTER COLUMN ${q(y.name)} TYPE ${y.physicalType};`);
      if (x.nullable && !y.nullable) tightens.push(setNotNull(b, y.name));
      else if (!x.nullable && y.nullable) alters.push(`ALTER TABLE ${b.full} ALTER COLUMN ${q(y.name)} DROP NOT NULL;`);
    }
  }

  for (const b of tables) {
    const a = before.get(b.t.id);
    if (!a || !surviving(b.t.id)) continue;
    if (a.comment !== b.comment) alters.push(`COMMENT ON TABLE ${b.full} IS ${lit(b.comment ?? '')};`);
    for (const c of b.t.columns)
      if (a.comments.has(c.id) && !retyped.has(c.id) && a.comments.get(c.id) !== b.comments.get(c.id)) alters.push(`ALTER TABLE ${b.full} ALTER COLUMN ${q(c.name)} COMMENT ${lit(b.comments.get(c.id) ?? '')};`);
    constraints(a.fks, b.fks, b.full, dropFks, addFks);
    constraints([...(a.pk ? [a.pk] : []), ...a.checks], [...(b.pk ? [b.pk] : []), ...b.checks], b.full, dropCons, addCons);
  }
  const list = unfilled.map((u) => `${u.table}.${u.column}`).join(', ');
  const backfill = unfilled.length
    ? [
        {
          ...diag(
            'ALTER_NEEDS_BACKFILL',
            '/physical',
            null,
            `Fill ${list} before running alter.contract.sql: it sets them NOT NULL, and existing rows have no value in them.`,
            'Run alter.expand.sql, fill the columns with your own UPDATE or MERGE, then run alter.contract.sql.',
          ),
          details: { columns: unfilled },
        },
      ]
    : [];
  return {
    expand: [...renames, ...dropFks, ...alters, ...creates],
    contract: [...fills, ...tightens, ...dropCons, ...addCons, ...destructive, ...retypes, ...addFks],
    refusals,
    backfill,
  };
}
