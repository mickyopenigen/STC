import type { Attribute, LogicalType, ModelObject, PhysicalColumn, PhysicalObject } from '@stc/schema';
import { slugify, uniqueId } from '../../ids/slug.js';
import { diag } from '../../validate/codes.js';
import type { PatternDef, PhysCtx } from '../engine.js';
import { physicalName, tableName } from '../naming.js';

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

/** The attributes a foreign key references: keyRole primary, else the business key. */
export function keyAttributes(o: ModelObject): Attribute[] {
  const primary = o.attributes.filter((a) => a.keyRole === 'primary');
  return primary.length ? primary : o.attributes.filter((a) => o.businessKey?.includes(a.id));
}

/** Settings audit columns, added to every generated table. */
export function auditColumns(tableId: string, taken: Set<string>, ctx: PhysCtx, objectId: string): PhysicalColumn[] {
  return (ctx.model.settings.auditColumns ?? []).map((a, k) => ({
    id: columnId(tableId, `audit_${slugify(a.name)}`, taken),
    name: ctx.name(a.name, `/settings/auditColumns/${k}/name`, objectId),
    physicalType: ctx.type(a, `/settings/auditColumns/${k}/logicalType`, objectId),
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
 * One table per logical object. scd2 also defaults to a surrogate key (the primary key), adds valid-from/valid-to/
 * is-current columns, and leaves the business key out of the primary key because it repeats per version.
 * `inherited` (a subtype.split subtype): no surrogate or primary key of its own; the caller adds the supertype's.
 */
export function objectTable(o: ModelObject, path: string, ctx: PhysCtx, pattern: string, inherited = false): PhysicalObject {
  const s = ctx.model.settings;
  const ns = s.namingStandard;
  const params = o.physicalization?.params ?? {};
  const id = ctx.tableId(o.id.slice('obj_'.length));
  const taken = new Set<string>();
  const scd2 = pattern === 'scd2';
  if (params.discriminatorColumn !== undefined && pattern !== 'subtype.rollup') {
    ctx.ignored(`${path}/physicalization/params/discriminatorColumn`, o.id, `${o.id} pins discriminatorColumn, which only applies to pattern subtype.rollup.`);
  }
  const attrs = attributeColumns(o, path, id, taken, ctx);

  const strategy = inherited ? 'none' : (s.surrogateKey?.strategy ?? (scd2 ? 'identity' : 'none'));
  const sk: PhysicalColumn[] =
    strategy === 'none'
      ? []
      : [
          {
            id: columnId(id, 'surrogate_key', taken),
            name: ctx.name(s.surrogateKey?.name ?? physicalName(`${o.name} sk`, ns), s.surrogateKey?.name !== undefined ? '/settings/surrogateKey/name' : `${path}/name`, o.id),
            physicalType: ctx.type({ logicalType: strategy === 'uuid' ? 'uuid' : 'bigint' }, '/settings/surrogateKey/strategy', o.id),
            nullable: false,
            role: 'surrogateKey',
          },
        ];

  const role = (key: 'validFrom' | 'validTo' | 'isCurrent', words: string, logicalType: LogicalType, nullable: boolean): PhysicalColumn => {
    const pinned = s.scd2?.[key];
    return {
      id: columnId(id, slugify(words), taken),
      name: ctx.name(pinned ?? physicalName(words, ns), pinned !== undefined ? `/settings/scd2/${key}` : `${path}/physicalization/pattern`, o.id),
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
  // scd2 without a surrogate: the business key repeats per version, so valid-from joins it in the primary key.
  if (scd2 && !sk.length) {
    if (keys.length) {
      ctx.diags.push(diag('SCD2_NO_SURROGATE', '/settings/surrogateKey/strategy', o.id, `${o.id} uses scd2 without a surrogate key, so it is keyed by its business key plus valid-from; set settings.surrogateKey.strategy to identity or uuid to add one.`));
    } else {
      ctx.invalid('/settings/surrogateKey/strategy', o.id, `${o.id} uses scd2 with surrogate-key strategy none and has no primary or business key, so nothing keys its versions; add a business key or a surrogate-key strategy.`);
    }
  }
  const primaryKey = sk.length ? sk.map((c) => c.id) : scd2 && keys.length ? [...keys, versions[0]!.id] : keys;
  return {
    id,
    name: ctx.name(tableName(o.name, ns), `${path}/name`, o.id),
    realizes: [o.id],
    generatedBy: { pattern, engineVersion: ctx.engineVersion },
    columns: [...sk, ...attrs, ...versions, ...auditColumns(id, taken, ctx, o.id)],
    ...(primaryKey.length ? { primaryKey } : {}),
    ...(params.partitionBy && { partitionBy: params.partitionBy.map(colOf) }),
    ...(params.clusterBy && { clusterBy: params.clusterBy.map(colOf) }),
    ...(params.tableProperties && { tableProperties: params.tableProperties }),
  };
}
