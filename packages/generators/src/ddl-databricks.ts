import { parseRef, type Diagnostic } from '@stc/core';
import type { Attribute, PhysicalObject, Vvl } from '@stc/schema';
import type { Artifact, CompileTarget } from './index.js';

export interface DdlDatabricksOptions {
  mode?: 'create';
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

/** Physical-layer Databricks DDL (create mode): one file per table plus an ordered deploy.sql. */
export const ddlDatabricks: CompileTarget<DdlDatabricksOptions> = {
  id: 'ddl-databricks',
  kind: 'ddl',
  version: VERSION,
  optionsSchema: {
    type: 'object',
    properties: {
      mode: { enum: ['create'], default: 'create' },
      catalog: { type: 'string', minLength: 1, default: 'main' },
      schema: { type: 'string', minLength: 1 },
      checks: { type: 'boolean', default: false },
    },
    additionalProperties: false,
  },

  check(model, registry, options) {
    if (registry) return [];
    // Without a registry, cross-model table and VVL names cannot be resolved; refuse rather than guess.
    const diags: Diagnostic[] = [];
    const refuse = (path: string, objectId: string, ref: string): void => {
      diags.push({ code: 'REF_CROSS_UNCHECKED', severity: 'error', path, objectId, message: `${ref} needs the registry to compile; pass --registry.` });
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
  },

  compile(model, registry, options) {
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

    const tables = model.physical.map((t) => {
      const full = tableName(t.id);
      const col = (id: string): string => q(t.columns.find((c) => c.id === id)!.name);
      const cols = (ids: readonly string[]): string => ids.map(col).join(', ');
      const lines = t.columns.map((c) => {
        const comment = description(c.realizes);
        return `  ${q(c.name)} ${c.physicalType}${c.nullable ? '' : ' NOT NULL'}${comment ? ` COMMENT ${lit(comment)}` : ''}`;
      });
      if (t.primaryKey?.length) lines.push(`  CONSTRAINT ${q(`${t.name}_pk`)} PRIMARY KEY (${cols(t.primaryKey)})`);
      const tableComment = description(t.realizes[0]);
      const create = [
        `CREATE TABLE ${full} (`,
        lines.join(',\n'),
        ')',
        'USING DELTA',
        ...(t.partitionBy?.length ? [`PARTITIONED BY (${cols(t.partitionBy)})`] : []),
        ...(t.clusterBy?.length ? [`CLUSTER BY (${cols(t.clusterBy)})`] : []),
        ...(tableComment ? [`COMMENT ${lit(tableComment)}`] : []),
        ...(t.tableProperties?.length ? [`TBLPROPERTIES (${t.tableProperties.map((p) => `${lit(p.key)} = ${lit(p.value)}`).join(', ')})`] : []),
      ].join('\n') + ';';

      const checks: string[] = [];
      if (options.checks)
        for (const c of t.columns) {
          const a = c.realizes ? (resolve(c.realizes) as Attribute | undefined) : undefined;
          if (!a) continue;
          const conds: string[] = [];
          if (a.vvlRef) conds.push(`${q(c.name)} IN (${(resolve(a.vvlRef) as Vvl).values.map((v) => lit(v.code)).join(', ')})`);
          if (a.min !== undefined) conds.push(`${q(c.name)} >= ${value(a.min)}`);
          if (a.max !== undefined) conds.push(`${q(c.name)} <= ${value(a.max)}`);
          if (conds.length) checks.push(`ALTER TABLE ${full} ADD CONSTRAINT ${q(`${t.name}_${c.name}_ck`)} CHECK (${conds.join(' AND ')});`);
        }

      const fks = (t.foreignKeys ?? []).map((fk) => {
        const target = resolve(fk.references.table) as PhysicalObject;
        const refCols = fk.references.columns.map((r) => q(target.columns.find((c) => c.id === parseRef(r).id)!.name)).join(', ');
        const name = `${t.name}_${fk.columns.map((id) => t.columns.find((c) => c.id === id)!.name).join('_')}_fk`;
        return `ALTER TABLE ${full} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${cols(fk.columns)}) REFERENCES ${tableName(fk.references.table)} (${refCols});`;
      });
      return { t, create: [create, ...checks], fks };
    });

    const header = (what: string): string => `-- Generated by STC ddl-databricks ${VERSION} from model '${model.model.id}'${what}. Do not edit; change the model and recompile.\n`;
    const sql = (path: string, what: string, statements: string[]): Artifact => ({
      path,
      mediaType: 'application/sql',
      content: header(what) + statements.map((s) => `\n${s}\n`).join(''),
    });
    // FKs last in deploy.sql so every referenced table already exists, whatever the order or cycles.
    return [
      sql('deploy.sql', '', [...tables.flatMap((x) => x.create), ...tables.flatMap((x) => x.fks)]),
      ...tables.map((x) => sql(`tables/${x.t.id}.sql`, `, table ${x.t.id}`, [...x.create, ...x.fks])),
    ];
  },
};
