import type { ImportIR, IrForeignKey, IrTable } from './ddl-parse.js';

/** One result row of a Unity Catalog query, by column name (the SQL Statement API returns every value as a string). */
export type UcRow = Readonly<Record<string, string | null>>;

/** Rows of each query in `unityCatalogQueries`, by key. */
export interface UcRows {
  tables: UcRow[];
  columns: UcRow[];
  primaryKeys: UcRow[];
  foreignKeys: UcRow[];
}

const quote = (id: string): string => `\`${id.replace(/`/g, '``')}\``;

/**
 * The read-only `information_schema` queries a Unity Catalog import runs (D29), all `SELECT`. The schema is the
 * named parameter `:schema`; the catalog, an identifier, is quoted into the SQL.
 */
export function unityCatalogQueries(catalog: string): Record<keyof UcRows, string> {
  const is = (view: string): string => `${quote(catalog)}.information_schema.${view}`;
  return {
    tables: `SELECT table_name, table_type, data_source_format, comment FROM ${is('tables')} WHERE table_schema = :schema ORDER BY table_name`,
    columns: `SELECT table_name, column_name, full_data_type, is_nullable, comment, partition_index FROM ${is('columns')} WHERE table_schema = :schema ORDER BY table_name, ordinal_position`,
    primaryKeys:
      `SELECT tc.table_name, tc.constraint_name, k.column_name FROM ${is('table_constraints')} tc ` +
      `JOIN ${is('key_column_usage')} k ON k.constraint_schema = tc.constraint_schema AND k.constraint_name = tc.constraint_name ` +
      `WHERE tc.table_schema = :schema AND tc.constraint_type = 'PRIMARY KEY' ORDER BY tc.table_name, k.ordinal_position`,
    // The referenced key's columns are in this catalog's information_schema only; a cross-catalog FK has null ref_*.
    foreignKeys:
      `SELECT k.table_name, rc.constraint_name, k.column_name, r.table_schema AS ref_schema, r.table_name AS ref_table, r.column_name AS ref_column ` +
      `FROM ${is('referential_constraints')} rc ` +
      `JOIN ${is('key_column_usage')} k ON k.constraint_schema = rc.constraint_schema AND k.constraint_name = rc.constraint_name ` +
      `LEFT JOIN ${is('key_column_usage')} r ON r.constraint_schema = rc.unique_constraint_schema AND r.constraint_name = rc.unique_constraint_name AND r.ordinal_position = k.position_in_unique_constraint ` +
      `WHERE rc.constraint_schema = :schema ORDER BY k.table_name, rc.constraint_name, k.ordinal_position`,
  };
}

/** Pure: `unityCatalogQueries` rows -> ImportIR, the same IR `parseDatabricksDdl` produces, for `planImport`. */
export function irFromUnityCatalog(catalog: string, schema: string, rows: UcRows): ImportIR {
  const ir: ImportIR = {
    tables: [],
    views: [],
    unmapped: [{ category: 'lost', item: 'information_schema', message: 'CHECK constraints, CLUSTER BY and table properties are not in information_schema; not imported.' }],
  };
  for (const t of rows.tables) {
    const name = t.table_name!;
    const base = { catalog, schema, name, ...(t.comment != null && { comment: t.comment }) };
    if (t.table_type?.includes('VIEW')) {
      ir.views.push({ ...base, query: '' });
      continue;
    }
    if (t.data_source_format != null && t.data_source_format !== 'DELTA') ir.unmapped.push({ category: 'changed', table: name, item: `USING ${t.data_source_format}`, message: 'Only Delta tables are generated.' });
    const cols = rows.columns.filter((c) => c.table_name === name);
    const pk = rows.primaryKeys.filter((k) => k.table_name === name);
    const partitionBy = cols
      .filter((c) => c.partition_index != null)
      .sort((a, b) => Number(a.partition_index) - Number(b.partition_index))
      .map((c) => c.column_name!);
    const foreignKeys: IrForeignKey[] = [];
    for (const k of rows.foreignKeys.filter((r) => r.table_name === name)) {
      if (k.ref_table == null) {
        if (!ir.unmapped.some((u) => u.table === name && u.item === k.constraint_name)) ir.unmapped.push({ category: 'lost', table: name, item: k.constraint_name!, message: 'References a table outside this catalog; not imported.' });
        continue;
      }
      let fk = foreignKeys.find((f) => f.name === k.constraint_name);
      if (!fk) foreignKeys.push((fk = { name: k.constraint_name!, columns: [], references: { catalog, schema: k.ref_schema!, name: k.ref_table, columns: [] } }));
      fk.columns.push(k.column_name!);
      fk.references.columns.push(k.ref_column!);
    }
    const table: IrTable = {
      ...base,
      columns: cols.map((c) => ({ name: c.column_name!, type: c.full_data_type!, notNull: c.is_nullable === 'NO', ...(c.comment != null && { comment: c.comment }) })),
      ...(pk.length > 0 && { primaryKey: { name: pk[0]!.constraint_name!, columns: pk.map((k) => k.column_name!) } }),
      foreignKeys,
      checks: [],
      ...(partitionBy.length > 0 && { partitionBy }),
    };
    ir.tables.push(table);
  }
  return ir;
}
