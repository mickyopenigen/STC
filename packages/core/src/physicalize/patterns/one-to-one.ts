import type { Attribute, AuditColumns, LogicalType, ModelObject, PhysicalColumn, PhysicalObject } from '@stc/schema';
import { slugify, uniqueId } from '../../ids/slug.js';
import { diag } from '../../validate/codes.js';
import type { PatternDef, PhysCtx } from '../engine.js';
import { physicalizationFix } from '../fix.js';
import { physicalName, tableName } from '../naming.js';
import { SURROGATE_TYPE } from '../types.js';

export const oneToOne: PatternDef = {
  id: '1:1',
  expand: (input, ctx) => (input.kind === 'object' ? [objectTable(input.object, input.path, ctx, '1:1')] : []),
};

/** Column IDs are `col_<table-slug>__<slug>`, with a numeric suffix on collision (D47). */
export function columnId(tableId: string, slug: string, taken: Set<string>): string {
  const id = uniqueId(`col_${tableId.slice('tbl_'.length)}_`, slug, taken);
  taken.add(id);
  return id;
}

/** The object's key, its business key (D67): the attributes with keyRole primary. */
export function keyAttributes(o: ModelObject): Attribute[] {
  return o.attributes.filter((a) => a.keyRole === 'primary');
}

/** Audit columns from `params.auditColumns`, else settings, added to every generated table. */
export function auditColumns(tableId: string, taken: Set<string>, ctx: PhysCtx, objectId: string, params: { auditColumns?: AuditColumns } | undefined, paramsPath: string): PhysicalColumn[] {
  const { value, path } = ctx.setting('auditColumns', params, paramsPath);
  const at = (k: number, f: string): string => path && `${path}/${k}/${f}`;
  return (value ?? []).map((a, k) => ({
    id: columnId(tableId, `audit_${slugify(a.name)}`, taken),
    name: ctx.name(a.name, at(k, 'name'), objectId),
    physicalType: ctx.type(a, at(k, 'logicalType'), objectId),
    nullable: false,
    role: 'audit',
  }));
}

/** One column per attribute of `o`, honouring its params.columns overrides; `nullable` forces nullability. */
export function attributeColumns(o: ModelObject, path: string, tableId: string, taken: Set<string>, ctx: PhysCtx, nullable?: true): PhysicalColumn[] {
  const params = o.physicalization?.params ?? {};
  return o.attributes.map((a, j) => {
    const k = params.columns?.findIndex((c) => c.attr === a.id) ?? -1;
    const ov = params.columns?.[k];
    const pinned = ov?.physicalName !== undefined;
    return {
      id: columnId(tableId, a.id.slice('att_'.length), taken),
      name: ctx.name(ov?.physicalName ?? physicalName(a.name, ctx.model.settings.namingStandard), pinned ? `${path}/physicalization/params/columns/${k}/physicalName` : `${path}/attributes/${j}/name`, o.id),
      physicalType: ov?.physicalType ?? ctx.type(a, `${path}/attributes/${j}/logicalType`, o.id),
      nullable: nullable ?? a.nullable ?? a.keyRole !== 'primary',
      realizes: a.id,
    };
  });
}

/**
 * One table per logical object. With history (scd2, D68) it also defaults to a surrogate key (the primary key), adds valid-from/valid-to/
 * is-current columns, and leaves the key attributes out of the primary key because they repeat per version.
 * `inherited` (a subtype.split subtype): no key attributes of its own; the caller adds the supertype's. Without history it
 * has no surrogate or primary key either; with history it keeps its own per-version surrogate key.
 */
export function objectTable(o: ModelObject, path: string, ctx: PhysCtx, pattern: string, inherited = false): PhysicalObject {
  const ns = ctx.model.settings.namingStandard;
  const params = o.physicalization?.params ?? {};
  const paramsPath = `${path}/physicalization/params`;
  const id = ctx.tableId(o.id.slice('obj_'.length));
  const taken = new Set<string>();
  const scd2 = o.physicalization?.history === 'scd2';
  const ownSk = !inherited || scd2;
  if (params.discriminatorColumn !== undefined && pattern !== 'subtype.rollup') {
    const at = `${path}/physicalization/params/discriminatorColumn`;
    ctx.ignored(at, o.id, `${o.id} pins discriminatorColumn, which only applies to pattern subtype.rollup.`, `Remove discriminatorColumn from ${o.id}, or set its pattern to subtype.rollup.`, physicalizationFix(ctx.model, at, `Remove discriminatorColumn from ${o.id}`));
  }
  if (params.scd2 !== undefined && !scd2) ctx.ignored(`${paramsPath}/scd2`, o.id, `${o.id} sets scd2 column names, which only apply with history (scd2).`, `Remove scd2 from ${o.id}'s params, or set its history to scd2.`, physicalizationFix(ctx.model, `${paramsPath}/scd2`, `Remove scd2 from ${o.id}`));
  if (params.surrogateKey !== undefined && !ownSk) ctx.ignored(`${paramsPath}/surrogateKey`, o.id, `${o.id} is keyed by its supertype's key, so it cannot set surrogateKey (only with history).`, `Remove surrogateKey from ${o.id}'s params.`, physicalizationFix(ctx.model, `${paramsPath}/surrogateKey`, `Remove surrogateKey from ${o.id}`));
  const attrs = attributeColumns(o, path, id, taken, ctx);

  const skSetting = ctx.setting('surrogateKey', params, paramsPath);
  const skName = skSetting.value?.name;
  const strategy = ownSk ? (skSetting.value?.strategy ?? (scd2 ? 'identity' : 'none')) : 'none';
  const sk: PhysicalColumn[] =
    strategy === 'none'
      ? []
      : [
          {
            id: columnId(id, 'surrogate_key', taken),
            name: ctx.name(skName ?? physicalName(`${o.name} sk`, ns), skName !== undefined ? `${skSetting.path}/name` : `${path}/name`, o.id),
            physicalType: ctx.type({ logicalType: SURROGATE_TYPE[strategy] }, `${skSetting.path}/strategy`, o.id),
            nullable: false,
            role: 'surrogateKey',
          },
        ];

  // scd2 column names merge field by field: the object's override, then settings.scd2, then the built-in name.
  const own = ctx.setting('scd2', params, paramsPath);
  const fallback = ctx.setting('scd2', undefined, paramsPath);
  const role = (key: 'validFrom' | 'validTo' | 'isCurrent', words: string, logicalType: LogicalType, nullable: boolean): PhysicalColumn => {
    const names = own.value?.[key] !== undefined ? own : fallback;
    const pinned = names.value?.[key];
    return {
      id: columnId(id, slugify(words), taken),
      name: ctx.name(pinned ?? physicalName(words, ns), pinned !== undefined ? `${names.path}/${key}` : `${path}/physicalization/pattern`, o.id),
      physicalType: ctx.type({ logicalType }, `${path}/physicalization/pattern`, o.id),
      nullable,
      role: key,
    };
  };
  // valid_to is null on the current version.
  const versions = scd2
    ? [role('validFrom', 'valid_from', 'timestamp_tz', false), role('validTo', 'valid_to', 'timestamp_tz', true), role('isCurrent', 'is_current', 'boolean', false)]
    : [];

  const colOf = (attr: string): string => attrs.find((c) => c.realizes === attr)?.id ?? attr;
  const keys = inherited ? [] : keyAttributes(o).map((a) => colOf(a.id));
  // scd2 without a surrogate: the key attributes repeat per version, so valid-from joins them in the primary key.
  if (scd2 && !sk.length) {
    if (keys.length || inherited) {
      ctx.diags.push(diag('SCD2_NO_SURROGATE', `${skSetting.path}/strategy`, o.id, `${o.id} keeps history (scd2) without a surrogate key, so it is keyed by ${inherited ? "its supertype's key" : 'its primary-key attributes'} plus valid-from.`, 'Set the surrogate-key strategy to identity, uuid or hash to add one.'));
    } else {
      ctx.invalid(`${skSetting.path}/strategy`, o.id, `${o.id} keeps history (scd2) with surrogate-key strategy none and has no primary key, so nothing keys its versions.`, `Give ${o.id} a primary key (Key: primary), or set the surrogate-key strategy to identity or uuid.`);
    }
  }
  const primaryKey = sk.length ? sk.map((c) => c.id) : scd2 && keys.length ? [...keys, versions[0]!.id] : keys;
  return {
    id,
    name: params.tableName !== undefined ? ctx.name(params.tableName, `${paramsPath}/tableName`, o.id) : ctx.name(tableName(o.name, ns), `${path}/name`, o.id),
    realizes: [o.id],
    // A 1:1 table with history keeps generatedBy scd2 (its pattern before D68), so existing physical layers are unchanged.
    generatedBy: { pattern: pattern === '1:1' && scd2 ? 'scd2' : pattern, engineVersion: ctx.engineVersion },
    columns: [...sk, ...attrs, ...versions, ...auditColumns(id, taken, ctx, o.id, params, paramsPath)],
    ...(primaryKey.length ? { primaryKey } : {}),
    ...(params.partitionBy && { partitionBy: params.partitionBy.map(colOf) }),
    ...(params.clusterBy && { clusterBy: params.clusterBy.map(colOf) }),
    ...(params.tableProperties && { tableProperties: params.tableProperties }),
  };
}
