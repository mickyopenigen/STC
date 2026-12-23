import type { LogicalType, Settings, SurrogateKeySettings } from '@stc/schema';

/** Default logical -> Databricks type table; settings.typeMapping.<target> overrides entries. */
const DATABRICKS: Readonly<Record<LogicalType, string>> = {
  string: 'STRING',
  integer: 'INT',
  bigint: 'BIGINT',
  decimal: 'DECIMAL',
  boolean: 'BOOLEAN',
  date: 'DATE',
  timestamp: 'TIMESTAMP_NTZ',
  timestamp_tz: 'TIMESTAMP',
  binary: 'BINARY',
  uuid: 'STRING',
};

/** What a surrogate key column holds, by strategy. The load fills it (D80, D81). */
export const SURROGATE_TYPE: Readonly<Record<Exclude<SurrogateKeySettings['strategy'], 'none'>, LogicalType>> = { identity: 'bigint', uuid: 'uuid', hash: 'string' };

export const DEFAULT_TARGET = 'databricks';

export interface TypedValue {
  logicalType: LogicalType;
  length?: number;
  precision?: number;
  scale?: number;
}

/** Physical type for the model's one target (D45), or undefined when neither the mapping nor the default covers it. */
export function physicalType(t: TypedValue, settings: Settings): string | undefined {
  const target = settings.targets?.[0] ?? DEFAULT_TARGET;
  const mapping = settings.typeMapping && Object.hasOwn(settings.typeMapping, target) ? settings.typeMapping[target] : undefined;
  const base =
    mapping && Object.hasOwn(mapping, t.logicalType) ? mapping[t.logicalType] : target === DEFAULT_TARGET ? DATABRICKS[t.logicalType] : undefined;
  if (base === undefined) return undefined;
  if (t.logicalType === 'decimal' && !base.includes('(')) return `${base}(${t.precision ?? 38},${t.scale ?? 0})`;
  // STRING takes no length; a mapped VARCHAR/CHAR does.
  if (t.logicalType === 'string' && t.length !== undefined && base !== 'STRING' && !base.includes('(')) return `${base}(${t.length})`;
  return base;
}
