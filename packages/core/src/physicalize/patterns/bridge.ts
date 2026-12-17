import type { FkColumnPin, PhysicalColumn, PhysicalObject, RelationshipPhysicalizationParams } from '@stc/schema';
import { parseRef } from '../../ids/refs.js';
import type { PatternDef, PhysCtx } from '../engine.js';
import { tableName } from '../naming.js';
import { auditColumns, columnId } from './one-to-one.js';

/** One end of a relationship or registry link, with its physical table and key columns. */
export interface End {
  end: 'from' | 'to';
  modelId: string;
  /** The end lives in another model: physical refs are qualified `<modelId>:<id>`. */
  foreign: boolean;
  table: PhysicalObject;
  /** Referenced columns; `attr` is set for key-attribute columns, absent for a surrogate key. `slug` seeds the FK column ID. */
  keys: { attr?: string; slug: string; col: PhysicalColumn }[];
}

/** What drives FK columns: a relationship (paths into the model) or a registry link (path ''). */
export interface Connection {
  source: string;
  name: string;
  namePath: string;
  path: string;
  /** `column`: a declared FK attribute's column (D43), which becomes the FK column with its name and type. */
  pins: readonly (FkColumnPin & { column?: PhysicalColumn })[];
  pinsPath: string;
  /** Overrides of settings (#85); paramsPath is '' for a registry link. */
  params?: RelationshipPhysicalizationParams;
  paramsPath: string;
  /** Pinned bridge table name and its path. */
  tableName?: string;
  tableNamePath: string;
}

export interface BridgeInput extends Connection {
  kind: 'bridge';
  from: End;
  to: End;
}

export const bridge: PatternDef = {
  id: 'bridge',
  expand(input, ctx) {
    if (input.kind !== 'bridge') return [];
    const id = ctx.tableId(input.source.slice(input.source.indexOf('_') + 1));
    const t: PhysicalObject = {
      id,
      name: input.tableName !== undefined
        ? ctx.name(input.tableName, input.tableNamePath, input.source)
        : ctx.name(tableName(input.name, ctx.model.settings.namingStandard), input.namePath, input.source),
      realizes: [input.source],
      generatedBy: { pattern: 'bridge', engineVersion: ctx.engineVersion },
      columns: auditColumns(id, new Set(), ctx, input.source, input.params, input.paramsPath),
    };
    const out = withForeignKey(withForeignKey(t, input.from, input, ctx, false), input.to, input, ctx, false);
    return [{ ...out, primaryKey: out.columns.filter((c) => c.role === 'foreignKey').map((c) => c.id) }];
  },
};

export function pinMatches(p: FkColumnPin, e: Pick<End, 'end' | 'modelId'>, attr: string | undefined): boolean {
  if (p.end !== e.end) return false;
  // An attr-less pin names the surrogate FK column; a pin with attr names a key-attribute FK column.
  if (p.attr === undefined || attr === undefined) return p.attr === attr;
  const r = parseRef(p.attr);
  return r.id === attr && (r.modelId === null || r.modelId === e.modelId);
}

/**
 * Adds one FK column per key of `e` (named after the referenced column unless pinned) before any scd2/audit columns.
 * A declared FK attribute's column moves there and becomes that FK column, under the derived FK column ID so the
 * table equals the pinned form; key/partition/cluster refs to the old column ID follow it.
 */
export function withForeignKey(t: PhysicalObject, e: End, c: Connection, ctx: PhysCtx, nullable: boolean): PhysicalObject {
  const moved = new Map<string, string>(); // declared column ID -> FK column ID
  const own = new Set(e.keys.flatMap((k) => c.pins.find((p) => pinMatches(p, e, k.attr))?.column?.id ?? []));
  t = { ...t, columns: t.columns.filter((x) => !own.has(x.id)) };
  const taken = new Set(t.columns.map((x) => x.id));
  const q = (id: string): string => (e.foreign ? `${e.modelId}:${id}` : id);
  const cols: PhysicalColumn[] = e.keys.map(({ attr, slug, col }) => {
    const k = c.pins.findIndex((p) => pinMatches(p, e, attr));
    const pin = c.pins[k];
    const o = pin?.column;
    const id = columnId(t.id, slug, taken);
    if (o) moved.set(o.id, id);
    return {
      id,
      name: o?.name ?? ctx.name(pin?.name ?? col.name, pin ? `${c.pinsPath}/${k}/name` : c.path, c.source),
      physicalType: o?.physicalType ?? col.physicalType,
      nullable: nullable && (o?.nullable ?? true),
      role: 'foreignKey',
    };
  });
  const at = t.columns.findIndex((x) => x.role !== undefined && x.role !== 'surrogateKey' && x.role !== 'foreignKey');
  const columns = at < 0 ? [...t.columns, ...cols] : [...t.columns.slice(0, at), ...cols, ...t.columns.slice(at)];
  for (const k of ['primaryKey', 'partitionBy', 'clusterBy'] as const) {
    const ids = t[k];
    if (moved.size && ids) t = { ...t, [k]: ids.map((x) => moved.get(x) ?? x) };
  }
  const [first, ...rest] = cols.map((x) => x.id);
  const [ref, ...refs] = e.keys.map((k) => q(k.col.id));
  if (first === undefined || ref === undefined) return { ...t, columns };
  const fk = { realizes: c.source, columns: [first, ...rest] as [string, ...string[]], references: { table: q(e.table.id), columns: [ref, ...refs] as [string, ...string[]] } };
  return { ...t, columns, foreignKeys: [...(t.foreignKeys ?? []), fk] };
}
