import { diag, diff, modelKind, parseRef, withDiagnosticLevels, type Diagnostic, type RegistryView } from '@stc/core';
import type { Attribute, ModelDoc, NamingStandard, PhysicalObject, Vvl } from '@stc/schema';
import { describeFill, takeovers, type Fill } from './ddl-fill.js';
import type { Artifact, CompileTarget } from './index.js';

export interface DdlDatabricksOptions {
  mode?: 'create' | 'alter';
  /** alter: the deployed version of this model; the CLI loads `--from <git-ref|file>` into it. */
  from?: ModelDoc;
  /** alter: emit drops, non-widening type changes and re-partitioning instead of refusing them. */
  allowDestructive?: boolean;
  /** Unity Catalog catalog of every table; default the owning model's `settings.ddl.catalog`, else `main`. */
  catalog?: string;
  /** Schema for this model's tables; default `settings.ddl.schema`, else the model ID. Other models' tables use their own. */
  schema?: string;
  /** Emit CHECK constraints from VVLs and min/max; default `settings.ddl.checks`, else true. */
  checks?: boolean;
}

const VERSION = '0.1.0';

/** Backtick-quoted identifier, so reserved words and pinned names stay valid. */
const q = (name: string): string => '`' + name.replace(/`/g, '``') + '`';
/** Spark SQL string literal: backslash escapes, and `''` would concatenate, so escape `'` as `\'`. */
const lit = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
/** Where a model's tables go and whether they get CHECKs: its `settings.ddl` with the defaults filled in (D74). */
export const ddlSettings = (model: ModelDoc): { catalog: string; schema: string; checks: boolean } => ({ catalog: 'main', schema: model.model.id, checks: true, ...model.settings.ddl });
const checksOn = (model: ModelDoc, options: DdlDatabricksOptions): boolean => options.checks ?? ddlSettings(model).checks;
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
      mode: { enum: ['create', 'alter'], default: 'create', description: 'create: DDL for every table. alter: only the changes since the --from version.' },
      from: { type: 'string', minLength: 1, description: 'The deployed version, as a model file or Git ref. Required with --mode alter.' },
      allowDestructive: { type: 'boolean', default: false, description: 'With --mode alter: write changes that can lose data instead of refusing them.' },
      // No schema defaults for these: a filled-in default would hide the model's settings.ddl (D74).
      catalog: { type: 'string', minLength: 1, description: "Catalog of the tables. Default: the model's settings.ddl.catalog, else main." },
      schema: { type: 'string', minLength: 1, description: "Schema of the tables. Default: the model's settings.ddl.schema, else the model ID." },
      checks: { type: 'boolean', description: "CHECK constraints from code lists and min/max. Default: the model's settings.ddl.checks, else true." },
    },
    additionalProperties: false,
    if: { properties: { mode: { const: 'alter' } }, required: ['mode'] },
    then: { required: ['from'] },
  },

  check(model, registry, options) {
    const diags = registry ? [] : [...unresolvable(model, options), ...(options.from ? unresolvable(options.from, options) : [])];
    if (diags.length || options.mode !== 'alter' || !options.from) return diags;
    const r = alter(options.from, model, registry, options);
    return withDiagnosticLevels(model.settings.diagnostics, [...r.conflicts, ...(options.allowDestructive ? [] : r.refusals), ...r.backfill]);
  },

  compile(model, registry, options) {
    if (options.mode === 'alter') {
      if (!options.from) throw new Error('ddl-databricks: alter mode needs options.from.');
      const r = alter(options.from, model, registry, options);
      return [
        sql(model, 'alter.expand.sql', ', alter mode, expand step: run first', r.expand),
        sql(model, 'alter.contract.sql', ', alter mode, contract step: run after alter.expand.sql and your fill', r.contract, r.header),
      ];
    }
    const tables = render(model, registry, options);
    const fks = (x: Table): string[] => [...x.fks.map((c) => addCon(x.full, c)), ...x.omitted];
    // FKs last in deploy.sql so every referenced table already exists, whatever the order or cycles.
    return [
      sql(model, 'deploy.sql', '', [...tables.flatMap(createOf), ...tables.flatMap(fks)], unenforcedNotes(tables.flatMap((x) => x.unenforced))),
      ...tables.map((x) => sql(model, `tables/${fileName(x.t.name)}.sql`, `, table ${x.t.id}`, [...createOf(x), ...fks(x)])),
    ];
  },
};

/** One comment line. Names are free text, and a line break in one would end the comment; a leading indent stays. */
const note = (s: string): string => `-- ${s.replace(/(?!^)\s+/g, ' ')}\n`;
const commentOut = (s: string): string => s.split(/\r\n?|\n/).map((l) => `-- ${l}`).join('\n');

/**
 * Create-mode DDL for the tables the selected objects become (#310), or undefined when they become none. `ids` holds
 * `obj_` IDs, `tbl_` IDs (Physical layer) or both. A link table comes along when every table it links does so through a
 * selected object; selected tables are taken exactly. A foreign key to a table that is not here is written in its place
 * but commented out, so the script runs and the key can be added later. Call `check` first, as for `compile`.
 */
export function ddlForSelection(model: ModelDoc, registry: RegistryView | undefined, ids: readonly string[]): Artifact | undefined {
  const all = render(model, registry, {});
  const ofObjects = new Set(all.filter((x) => x.t.realizes.some((id) => ids.includes(id))).map((x) => x.t.id));
  const isLink = (x: Table): boolean => x.t.generatedBy.pattern === 'bridge';
  const tables = all.filter((x) => ids.includes(x.t.id) || ofObjects.has(x.t.id) || (isLink(x) && x.targets.every((t) => ofObjects.has(t.id))));
  if (!tables.length) return undefined;
  const here = new Set(tables.map((x) => x.t.id));
  const away = (c: Con): boolean => !here.has(c.to!.id);
  const why = (to: Target): string => (to.id.includes(':') ? `belongs to the model '${parseRef(to.id).modelId}'` : 'was not selected');
  const fk = (x: Table, c: Con): string =>
    away(c)
      ? `${note(`This foreign key is commented out because the table it points to, ${c.to!.full}, ${why(c.to!)}. Once that table exists, remove the two dashes in front of ALTER TABLE and run it.`)}${commentOut(addCon(x.full, c))}`
      : addCon(x.full, c);

  const names = (xs: { name: string }[]): string => xs.map((x) => x.name).join(', ');
  const links = (x: Table): string => `  ${x.t.name} links ${x.targets.map((t) => t.name).join(' and ')}.`;
  const objects = (x: Table): ModelDoc['objects'] => model.objects.filter((o) => x.t.realizes.includes(o.id));
  const added = tables.filter((x) => isLink(x) && !ids.includes(x.t.id));
  const left = all.filter((x) => isLink(x) && !here.has(x.t.id) && x.targets.some((t) => here.has(t.id)));
  const tableless = model.objects.filter((o) => ids.includes(o.id) && !all.some((x) => x.t.realizes.includes(o.id)));
  const off = tables.flatMap((x) => x.fks.filter(away)).length;
  const notes = [
    `Tables: ${names(tables.map((x) => x.t))}.`,
    ...tables.filter((x) => objects(x).length > 1).map((x) => `  ${x.t.name} stores all of these objects: ${names(objects(x))}.`),
    ...(added.length ? ['Link tables included, because everything they link was selected:', ...added.map(links)] : []),
    ...(left.length ? ['Link tables not included, because a table they link is not included or they were not selected themselves:', ...left.map(links)] : []),
    ...(tableless.length ? [`Selected, but without a table: ${names(tableless)}.`] : []),
    ...(off ? [`Foreign keys commented out below, because the table they point to is not in this script: ${off}.`] : []),
  ];
  const header = note(`Generated by STC ddl-databricks ${VERSION} from model '${model.model.id}', only for what was selected. To change a table, change the model and generate again.`);
  const statements = [...tables.flatMap(createOf), ...tables.flatMap((x) => [...x.fks.map((c) => fk(x, c)), ...x.omitted])];
  return {
    path: 'selection.sql',
    mediaType: 'application/sql',
    content: `${header}--\n${notes.map(note).join('')}${unenforcedNotes(tables.flatMap((x) => x.unenforced))}${statements.map((s) => `\n${s}\n`).join('')}`,
  };
}

/** Cross-model table and VVL names cannot be resolved without a registry; refuse rather than guess. */
function unresolvable(model: ModelDoc, options: DdlDatabricksOptions): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const refuse = (path: string, objectId: string, ref: string, hint = 'Pass --registry.'): void => {
    diags.push({ code: 'REF_CROSS_UNCHECKED', severity: 'error', path, objectId, message: `${ref} needs the registry to compile.`, hint });
  };
  model.physical.forEach((t, i) =>
    (t.foreignKeys ?? []).forEach((fk, j) => {
      if (parseRef(fk.references.table).modelId) refuse(`/physical/${i}/foreignKeys/${j}/references/table`, t.id, fk.references.table);
    }),
  );
  if (checksOn(model, options))
    model.objects.forEach((o, i) =>
      o.attributes.forEach((a, j) => {
        if (a.vvlRef && parseRef(a.vvlRef).modelId) refuse(`/objects/${i}/attributes/${j}/vvlRef`, a.id, a.vvlRef, 'Pass --registry, or turn CHECK constraints off with --no-checks.');
      }),
    );
  return diags;
}

interface Con {
  name: string;
  body: string;
  /** checks: the column's type, as Delta cannot retype a column a CHECK names. */
  type?: string;
  /** Keys: IDs of its table and columns, and of the ones it references. */
  on?: readonly string[];
  /** Foreign keys: the table referenced. */
  to?: Target;
}
/** A table a foreign key references; `id` is qualified when it is in another model. */
interface Target {
  id: string;
  name: string;
  full: string;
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
  /** The table each foreign key references, omitted ones too. */
  targets: Target[];
  /** Model rules no statement here enforces, for the deploy.sql header. */
  unenforced: string[];
}

function render(model: ModelDoc, registry: RegistryView | undefined, options: DdlDatabricksOptions): Table[] {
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
    const own = !m || m === model.model.id;
    const ddl = ddlSettings(own ? model : registry!.model(m)!);
    return [options.catalog ?? ddl.catalog, (own ? options.schema : undefined) ?? ddl.schema, (resolve(ref) as PhysicalObject).name].map(q).join('.');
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
    const unenforced: string[] = [];
    const on = checksOn(model, options);
    for (const c of t.columns) {
      const a = c.realizes ? (resolve(c.realizes) as Attribute | undefined) : undefined;
      if (!a) continue;
      const skip = (rule: string): void => void unenforced.push(`${t.name}.${c.name}: ${rule}`);
      if (a.unique || a.keyRole === 'alternate') skip('unique');
      if (a.pattern !== undefined) skip('text pattern');
      if (a.applicableWhen) skip('only applies under a condition');
      if (!on) {
        if (a.vvlRef) skip('code list (CHECK constraints are off)');
        if (a.min !== undefined || a.max !== undefined) skip('minimum or maximum (CHECK constraints are off)');
        continue;
      }
      const codes = a.vvlRef ? (resolve(a.vvlRef) as Vvl).values : [];
      if (a.vvlRef && !codes.length) skip('code list (the list is empty)');
      const conds: string[] = [];
      if (codes.length) conds.push(`${q(c.name)} IN (${codes.map((v) => lit(v.code)).join(', ')})`);
      if (a.min !== undefined) conds.push(`${q(c.name)} >= ${value(a.min)}`);
      if (a.max !== undefined) conds.push(`${q(c.name)} <= ${value(a.max)}`);
      if (!conds.length) continue;
      const all = conds.join(' AND ');
      // Delta rejects a row whose CHECK is NULL, so a nullable column must allow NULL explicitly.
      const body = c.nullable ? `${q(c.name)} IS NULL OR ${conds.length > 1 ? `(${all})` : all}` : all;
      checks.push({ name: `${t.name}_${c.name}_ck`, body: `CHECK (${body})`, type: c.physicalType });
    }
    for (const id of t.realizes) for (const r of model.objects.find((o) => o.id === id)?.rules ?? []) unenforced.push(`${t.name}: rule "${r.name}"`);
    const fks: Con[] = [];
    const omitted: string[] = [];
    const targets: Target[] = [];
    /** The named column; a reference that dangles is a bug in physicalize, not something the author can fix. */
    const named = (x: PhysicalObject, id: string): string => {
      const c = x.columns.find((y) => y.id === id);
      if (!c) throw new Error(`ddl-databricks: a foreign key of ${t.id} uses ${id}, which ${x.id} does not have`);
      return c.name;
    };
    for (const fk of t.foreignKeys ?? []) {
      const target = resolve(fk.references.table) as PhysicalObject;
      const refIds = fk.references.columns.map((r) => parseRef(r).id);
      const refCols = refIds.map((id) => q(named(target, id))).join(', ');
      // FKs over the same shared columns are told apart by the table they reference (D75).
      const twin = t.foreignKeys!.some((x) => x !== fk && String(x.columns) === String(fk.columns));
      const name = `${t.name}_${fk.columns.map((id) => named(t, id)).join('_')}${twin ? `_${target.name}` : ''}_fk`;
      const { modelId, id: targetId } = parseRef(fk.references.table);
      const to: Target = { id: modelId && modelId !== model.model.id ? fk.references.table : targetId, name: target.name, full: tableName(fk.references.table) };
      targets.push(to);
      const pk = target.primaryKey ?? [];
      // e.g. fkReferences: businessKey onto a surrogate-keyed table, or an scd2 table keyed by its key attributes + valid-from.
      if (refIds.length !== pk.length || !refIds.every((id) => pk.includes(id)))
        omitted.push(`-- FK ${name} to ${tableName(fk.references.table)} (${refCols}) omitted: referenced columns are not its primary key.`);
      else fks.push({ name, body: `FOREIGN KEY (${cols(t, fk.columns)}) REFERENCES ${tableName(fk.references.table)} (${refCols})`, on: [t.id, ...fk.columns, fk.references.table, ...fk.references.columns], to });
    }
    const pk = t.primaryKey?.length ? { name: `${t.name}_pk`, body: `PRIMARY KEY (${cols(t, t.primaryKey)})`, on: [t.id, ...t.primaryKey] } : undefined;
    return { t, full: tableName(t.id), comment: description(t.realizes[0]), defs, loose, comments, pk, checks, fks, omitted, targets, unenforced };
  });
}

const cols = (t: PhysicalObject, ids: readonly string[]): string => ids.map((id) => q(t.columns.find((c) => c.id === id)!.name)).join(', ');
const dropCon = (full: string, c: Con): string => `ALTER TABLE ${full} DROP CONSTRAINT ${q(c.name)};`;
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

/**
 * A table's file name: its physical name (unique ignoring case, NAMING_VIOLATION), with `%XX` for characters Windows
 * forbids and for the first letter of its device names (`con`, `nul`), so two tables never share a file.
 */
const fileName = (table: string): string =>
  table.replace(/[<>:"/\\|?*%\p{Cc}]|^(?=(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))./giu, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

const unenforcedNotes = (rules: string[]): string =>
  rules.length ? `--\n-- Rules in the model that this DDL does not enforce:\n${rules.map((u) => `--   ${u.replace(/\s+/g, ' ')}\n`).join('')}` : '';

function sql(model: ModelDoc, path: string, what: string, statements: string[], notes = ''): Artifact {
  const header = `-- Generated by STC ddl-databricks ${VERSION} from model '${model.model.id}'${what}. Do not edit; change the model and recompile.\n`;
  return { path, mediaType: 'application/sql', content: header + notes + statements.map((s) => `\n${s}\n`).join('') };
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

/**
 * Table properties Delta needs before a statement in the alter files can run, with the values that will do, the one STC
 * sets first (D83). `id` column mapping renames and drops too, and Delta cannot change it to `name`.
 */
const NEEDED = {
  'delta.columnMapping.mode': ['name', 'id'],
  'delta.enableTypeWidening': ['true'],
  'delta.feature.timestampNtz': ['supported'],
} as const;
type Needed = keyof typeof NEEDED;
const isNtz = (type: string): boolean => /\bTIMESTAMP_NTZ\b/i.test(type);

/** `<name>_new`, then `_new2`, `_new3`...: cut to maxLength, never reserved or taken (Databricks names ignore case). */
function tempName(name: string, taken: Set<string>, ns: NamingStandard = {}): string {
  for (let i = 1; ; i++) {
    const sfx = `_new${i > 1 ? i : ''}`;
    const t = (ns.maxLength === undefined ? name : name.slice(0, Math.max(0, ns.maxLength - sfx.length)).replace(/_+$/, '')) + sfx;
    if (!taken.has(t.toLowerCase()) && !(ns.reservedWords ?? []).some((w) => w.toLowerCase() === t.toLowerCase())) return t;
  }
}

/**
 * `from` with the current IDs of FK columns that are still the same column: same table, same name, an FK of the same
 * relationship. An FK column's ID depends on the table's other links, so adding or removing one can re-number a column
 * that is otherwise unchanged; compared by ID it would be dropped, or worse, renamed into another link's column.
 */
function keepColumnIds(from: ModelDoc, model: ModelDoc): ModelDoc {
  const links = (t: PhysicalObject, id: string): string[] => (t.foreignKeys ?? []).filter((f) => f.columns.includes(id)).map((f) => f.realizes);
  const byTable = new Map<string, (id: string) => string>();
  for (const t of from.physical) {
    const now = model.physical.find((x) => x.id === t.id);
    if (!now) continue;
    const ids = new Map<string, string>();
    for (const c of t.columns) {
      const same = now.columns.find((x) => x.name === c.name);
      if (same && same.id !== c.id && links(t, c.id).some((r) => links(now, same.id).includes(r))) ids.set(c.id, same.id);
    }
    if (!ids.size) continue;
    const claimed = new Set(ids.values());
    // A column whose ID another one takes over is gone, or renamed: either way no longer the column with that ID.
    byTable.set(t.id, (id) => ids.get(id) ?? (claimed.has(id) ? `${id}__before` : id));
  }
  if (!byTable.size) return from;
  const all = (table: string, ids: readonly string[]): [string, ...string[]] => ids.map(byTable.get(table) ?? ((id) => id)) as [string, ...string[]];
  return {
    ...from,
    physical: from.physical.map((t) => ({
      ...t,
      columns: t.columns.map((c) => ({ ...c, id: all(t.id, [c.id])[0] })),
      ...(t.primaryKey && { primaryKey: all(t.id, t.primaryKey) }),
      ...(t.partitionBy && { partitionBy: all(t.id, t.partitionBy) }),
      ...(t.clusterBy && { clusterBy: all(t.id, t.clusterBy) }),
      ...(t.foreignKeys && { foreignKeys: t.foreignKeys.map((f) => ({ ...f, columns: all(t.id, f.columns), references: { ...f.references, columns: all(f.references.table, f.references.columns) } })) }),
    })),
  };
}

/**
 * ALTER statements taking the deployed `from` version to `model`, driven by core's semantic diff of the physical
 * section, split expand/contract (D69). Comments and constraints derive from the logical layer too, so they are
 * compared as rendered. expand must run on a populated table, so it never tightens or drops a column: renames, dropped
 * FKs, column and table changes (new columns nullable), new tables. contract runs after the team's fill: SET NOT NULL
 * on new columns, then on existing ones, dropped and re-added constraints, destructive drops, then new FKs (last, so
 * every referenced table and key exists). A non-widening type change adds the new column in expand (under a temporary
 * name while an old column holds its name) and drops the old one in contract, so the team can fill the new one from it.
 * Delta refuses to rename, retype or drop a column a CHECK names, so changed CHECKs are dropped first of all in expand
 * and added after every column change in contract (D74). A key that names such a re-added column is dropped and added
 * again even though its text is unchanged: its foreign keys go in expand, the primary key before the old column is
 * dropped, and it comes back once the new column has its final name and is NOT NULL. RENAME COLUMN and DROP TABLE take
 * the keys that use the column or table with them. So keys on a renamed column or table are dropped before the renames,
 * under the old names, and foreign keys to a recreated table are dropped and added again. The table properties that any
 * of this needs, in either file, are set first of all (D83), so that a table that refuses them still has its keys.
 */
function alter(
  from: ModelDoc,
  model: ModelDoc,
  registry: RegistryView | undefined,
  options: DdlDatabricksOptions,
): { expand: string[]; contract: string[]; refusals: Diagnostic[]; conflicts: Diagnostic[]; backfill: Diagnostic[]; header: string } {
  from = keepColumnIds(from, model);
  const before = new Map(render(from, registry, options).map((x) => [x.t.id, x]));
  const tables = render(model, registry, options);
  const after = new Map(tables.map((x) => [x.t.id, x]));
  const changes = diff(from, model, modelKind).filter((c) => c.section === 'physical');
  // Delta cannot re-partition in place.
  const recreate = new Set(changes.filter((c) => c.entity === 'physicalObject' && c.fields?.some((f) => f.path === '/partitionBy')).map((c) => c.id));
  // Nor can a table move to another catalog or schema.
  const place = (x: Table): string => x.full.slice(0, -q(x.t.name).length);
  const moved = new Set(tables.filter((b) => before.has(b.t.id) && place(before.get(b.t.id)!) !== place(b)).map((b) => b.t.id));
  for (const id of moved) {
    recreate.add(id);
    if (!changes.some((c) => c.entity === 'physicalObject' && c.id === id)) changes.push({ kind: 'changed', section: 'physical', entity: 'physicalObject', id });
  }
  /** Before 1.12 CHECKs were off unless a flag asked for them, so such a version does not say whether they are deployed. */
  const unsure = options.checks === undefined && from.settings.ddl?.checks === undefined && Number(from.formatVersion.split('.')[1]) < 12;
  const surviving = (id: string): boolean => before.has(id) && after.has(id) && !recreate.has(id);
  const column = (x: Table, id: string): PhysicalObject['columns'][number] => x.t.columns.find((c) => c.id === id)!;

  const refusals: Diagnostic[] = [];
  const refuse = (objectId: string, message: string): void => {
    refusals.push(diag('DDL_DESTRUCTIVE_CHANGE', '/physical', objectId, message, 'Review the data impact, then pass --allow-destructive to emit it.'));
  };
  const conflicts: Diagnostic[] = [];
  const needs = new Map<string, Set<Needed>>();
  const need = (table: string, key: Needed): void => void needs.set(table, (needs.get(table) ?? new Set<Needed>()).add(key));
  /** A table that already has a TIMESTAMP_NTZ column has the feature. */
  const needNtz = (table: string, type: string): void => {
    if (isNtz(type) && !before.get(table)!.t.columns.some((c) => isNtz(c.physicalType))) need(table, 'delta.feature.timestampNtz');
  };
  const settings: string[] = [], props: string[] = [];
  const renames: string[] = [], dropFks: string[] = [], alters: string[] = [], creates: string[] = [];
  const fills: string[] = [], tightens: string[] = [], dropCons: string[] = [], addCons: string[] = [], destructive: string[] = [], addFks: string[] = [];
  const addKeys: string[] = [], renamedFks: string[] = [], renamedPks: string[] = [];
  /** DROP NOT NULL on columns of the deployed primary key, by table: Databricks refuses it while that key exists. */
  const unkeyed = new Map<string, string[]>();
  const loosens: string[] = [];
  const retypes: string[] = [], dropChecks: string[] = [], addChecks: string[] = [];
  const unfilled: Fill['columns'] = [], tightened: Fill['tightened'] = [];
  /** Per table, lower-cased names a temporary column must avoid; retyped column IDs, with the name each has during the fill, skip the comment pass. */
  const taken = new Map<string, Set<string>>();
  const retyped = new Map<string, string>();
  /** Tables and columns that expand renames. */
  const renamed = new Set<string>();
  const setNotNull = (x: Table, name: string): string => `ALTER TABLE ${x.full} ALTER COLUMN ${q(name)} SET NOT NULL;`;
  const touches = (c: Con, ids: { has(id: string): boolean }): boolean => !!c.on?.some((id) => ids.has(id));
  const readded = (c: Con): boolean => touches(c, retyped) || touches(c, recreate);
  const constraints = (xs: Con[], ys: Con[], full: string, drop: (c: Con) => void, add: string[]): void => {
    const key = (c: Con): string => `${c.name}\u0000${c.body}\u0000${c.type ?? ''}`;
    const [ka, kb] = [new Set(xs.map(key)), new Set(ys.map(key))];
    for (const x of xs) if (!kb.has(key(x)) || readded(x)) drop(x);
    for (const y of ys) if (!ka.has(key(y)) || readded(y)) add.push(addCon(full, y));
  };

  for (const c of changes) {
    if (c.entity === 'physicalObject') {
      const [a, b] = [before.get(c.id), after.get(c.id)];
      if (a && !surviving(c.id)) {
        refuse(
          c.id,
          b && moved.has(c.id)
            ? `Table ${a.full} moves to ${b.full}, so it would be dropped and recreated. If it is already deployed there, pass --catalog and --schema to alter it in place.`
            : recreate.has(c.id)
              ? `Table ${a.full} changes its partitioning, so it would be dropped and recreated.`
              : `Table ${a.full} would be dropped.`,
        );
        destructive.push(`DROP TABLE ${a.full};`);
      }
      if (b && !surviving(c.id)) {
        // A recreated table can only be created after its drop; a new one is empty, so its NOT NULLs can go in expand.
        (a ? destructive : creates).push(...createOf(b));
        addFks.push(...b.fks.map((f) => addCon(b.full, f)), ...b.omitted);
      }
      if (!a || !b || !surviving(c.id) || c.kind !== 'changed') continue;
      for (const f of c.fields ?? []) {
        if (f.path === '/name') {
          renames.push(`ALTER TABLE ${a.full} RENAME TO ${b.full};`);
          renamed.add(c.id);
        } else if (f.path === '/clusterBy') alters.push(`ALTER TABLE ${b.full} CLUSTER BY ${b.t.clusterBy?.length ? `(${cols(b.t, b.t.clusterBy)})` : 'NONE'};`);
      }
    } else if (c.entity === 'physicalColumn') {
      // A column that moved between tables is dropped from the old one and added to the new one.
      const oldParent = c.kind === 'moved' ? String(c.fields![0]!.before) : c.parentId!;
      const [a, b] = [before.get(oldParent), after.get(c.parentId!)];
      if ((c.kind === 'removed' || c.kind === 'moved') && surviving(oldParent)) {
        const name = column(a!, c.id).name;
        refuse(c.id, `Column ${name} of ${a!.full} would be dropped.`);
        need(oldParent, 'delta.columnMapping.mode');
        destructive.push(`ALTER TABLE ${after.get(oldParent)!.full} DROP COLUMN ${q(name)};`);
      }
      if (!b || !surviving(c.parentId!)) continue;
      // Delta rejects NOT NULL in ADD COLUMN and existing rows read a new column as NULL: add it nullable, the team fills it, contract sets NOT NULL.
      if (c.kind === 'added' || c.kind === 'moved') {
        const y = column(b, c.id);
        needNtz(b.t.id, y.physicalType);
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
        retyped.set(c.id, name);
        need(b.t.id, 'delta.columnMapping.mode');
        needNtz(b.t.id, y.physicalType);
        alters.push(`ALTER TABLE ${b.full} ADD COLUMN ${q(name)}${b.loose.get(c.id)!.slice(q(y.name).length)};`);
        destructive.push(`ALTER TABLE ${b.full} DROP COLUMN ${q(x.name)};`);
        if (clash) retypes.push(`ALTER TABLE ${b.full} RENAME COLUMN ${q(name)} TO ${q(y.name)};`);
        if (!y.nullable) {
          retypes.push(setNotNull(b, y.name));
          unfilled.push({ table: b.t.name, column: name });
        }
        continue;
      }
      if (x.name !== y.name) {
        renames.push(`ALTER TABLE ${b.full} RENAME COLUMN ${q(x.name)} TO ${q(y.name)};`);
        renamed.add(c.id);
        need(b.t.id, 'delta.columnMapping.mode');
      }
      if (x.physicalType !== y.physicalType) {
        alters.push(`ALTER TABLE ${b.full} ALTER COLUMN ${q(y.name)} TYPE ${y.physicalType};`);
        need(b.t.id, 'delta.enableTypeWidening');
        needNtz(b.t.id, y.physicalType);
      }
      if (x.nullable && !y.nullable) {
        tightens.push(setNotNull(b, y.name));
        tightened.push({ table: b.t.name, column: y.name });
      } else if (!x.nullable && y.nullable) {
        const loosen = `ALTER TABLE ${b.full} ALTER COLUMN ${q(y.name)} DROP NOT NULL;`;
        if (a!.t.primaryKey?.includes(c.id)) unkeyed.set(b.t.id, [...(unkeyed.get(b.t.id) ?? []), loosen]);
        else alters.push(loosen);
      }
    }
  }

  // A table dropped in contract goes after the primary keys, so its foreign key onto a re-added one must go first.
  for (const a of before.values())
    if (!surviving(a.t.id)) for (const f of a.fks) if (touches(f, renamed) || touches(f, retyped)) (touches(f, renamed) ? renamedFks : dropFks).push(dropCon(a.full, f));
  for (const b of tables) {
    const a = before.get(b.t.id);
    if (!a || !surviving(b.t.id)) continue;
    const kv = (x: Table): Map<string, string> => new Map((x.t.tableProperties ?? []).map((p) => [p.key, p.value]));
    const [pa, pb] = [kv(a), kv(b)];
    const early: [string, string][] = [];
    for (const key of Object.keys(NEEDED) as Needed[]) {
      // Delta ignores the case of its own property names.
      const spelled = (m: Map<string, string>): string => [...m.keys()].find((k) => k.toLowerCase() === key.toLowerCase()) ?? key;
      const [ka, kb] = [spelled(pa), spelled(pb)];
      const [was, now] = [pa.get(ka), pb.get(kb)];
      const [wasId, nowId] = [was, now].map((v) => v?.toLowerCase() === 'id');
      if (key === 'delta.columnMapping.mode' && (nowId ? !wasId : wasId && now?.toLowerCase() === 'name')) {
        conflicts.push(
          diag(
            'PHYS_PARAM_INVALID',
            '/physical',
            b.t.id,
            `Table ${b.full} has the table property ${key} = ${now}, but Databricks cannot switch an existing table ${nowId ? 'to id' : 'from id to name'}.`,
            nowId ? `Set ${key} to name, or remove it from the table properties.` : `Set ${key} back to id, which also allows renames and drops.`,
          ),
        );
        continue;
      }
      if (!needs.get(b.t.id)?.has(key)) continue;
      const works = (v: string | undefined): boolean => NEEDED[key].some((x) => x === v?.toLowerCase());
      if (now !== undefined && !works(now))
        conflicts.push(
          diag(
            'PHYS_PARAM_INVALID',
            '/physical',
            b.t.id,
            `Table ${b.full} has the table property ${key} = ${now}, but this change needs it to be ${NEEDED[key][0]}.`,
            `Remove ${key} from the table properties, or set it to ${NEEDED[key][0]}. Older readers may then no longer be able to read the table.`,
          ),
        );
      else if (!works(was) || (now !== undefined && now !== was)) early.push([kb, now ?? NEEDED[key][0]]);
      // Settled here: the comparison below neither repeats it nor unsets what this change still needs.
      pa.delete(ka);
      pb.delete(kb);
    }
    const setProps = (full: string, ps: [string, string][]): string => `ALTER TABLE ${full} SET TBLPROPERTIES (${ps.map(([k, v]) => `${lit(k)} = ${lit(v)}`).join(', ')});`;
    // Under the old table name: these run before the renames.
    if (early.length) settings.push(setProps(a.full, early));
    const unset = [...pa.keys()].filter((k) => !pb.has(k));
    const set = [...pb].filter(([k, v]) => pa.get(k) !== v);
    // Valid Databricks SQL that sqlglot 30.40 cannot parse, so no golden covers it.
    if (unset.length) props.push(`ALTER TABLE ${b.full} UNSET TBLPROPERTIES (${unset.map(lit).join(', ')});`);
    if (set.length) props.push(setProps(b.full, set));
    if (a.comment !== b.comment) alters.push(`COMMENT ON TABLE ${b.full} IS ${lit(b.comment ?? '')};`);
    for (const c of b.t.columns)
      if (a.comments.has(c.id) && !retyped.has(c.id) && a.comments.get(c.id) !== b.comments.get(c.id)) alters.push(`ALTER TABLE ${b.full} ALTER COLUMN ${q(c.name)} COMMENT ${lit(b.comments.get(c.id) ?? '')};`);
    constraints(a.fks, b.fks, b.full, (f) => (touches(f, renamed) ? renamedFks.push(dropCon(a.full, f)) : dropFks.push(dropCon(b.full, f))), addFks);
    constraints(a.pk ? [a.pk] : [], b.pk ? [b.pk] : [], b.full, (k) => (touches(k, renamed) ? renamedPks.push(dropCon(a.full, k)) : dropCons.push(dropCon(b.full, k))), b.pk && readded(b.pk) ? addKeys : addCons);
    // A key on a renamed table or column is already gone in expand; any other is dropped in contract.
    (a.pk && touches(a.pk, renamed) ? alters : loosens).push(...(unkeyed.get(b.t.id) ?? []));
    // Dropped under the old table name: these run before the renames.
    if (unsure) {
      dropChecks.push(...a.checks.map((c) => `ALTER TABLE ${a.full} DROP CONSTRAINT IF EXISTS ${q(c.name)};`));
      addChecks.push(...b.checks.map((c) => addCon(b.full, c)));
    } else constraints(a.checks, b.checks, b.full, (c) => dropChecks.push(dropCon(a.full, c)), addChecks);
  }
  if (settings.length)
    settings.unshift(
      [
        '-- Databricks needs these table settings before it can rename, drop or change the type of a column, or add a',
        '-- TIMESTAMP_NTZ column to an existing table. alter.contract.sql may need them too. They stay on, and older readers may',
        '-- no longer be able to read these tables: check what else reads them before you run this file.',
      ].join('\n'),
    );
  if (unsure && dropChecks.length)
    dropChecks.unshift(
      '-- The earlier version does not say whether its CHECK constraints are deployed, so they are all dropped here and\n-- the current ones are added in alter.contract.sql. Save the CHECK constraints setting in the model to stop this.',
    );
  if (addChecks.length) addChecks.unshift('-- Adding a CHECK constraint fails if existing rows break the rule: fix those rows first, or compile with --no-checks.');
  return {
    expand: [...settings, ...dropChecks, ...renamedFks, ...renamedPks, ...renames, ...dropFks, ...props, ...alters, ...creates],
    contract: [...fills, ...tightens, ...dropCons, ...loosens, ...addCons, ...destructive, ...retypes, ...addKeys, ...addChecks, ...addFks],
    refusals,
    conflicts,
    ...describeFill({ columns: unfilled, tightened, ...takeovers(from, model, recreate, retyped) }),
  };
}
