import type { ModelObject, PhysicalColumn, PhysicalObject } from '@stc/schema';
import type { PatternDef, PatternInput, PhysCtx } from '../engine.js';
import { physicalizationFix } from '../fix.js';
import { physicalName } from '../naming.js';
import { withForeignKey, type End } from './bridge.js';
import { attributeColumns, columnId, objectTable } from './one-to-one.js';

type ObjectInput = Extract<PatternInput, { kind: 'object' }>;

/** The logical subtypes the supertype's pattern realizes, by ID. Their own pattern may only be 1:1 (to carry params). */
function subtypes(input: ObjectInput, ctx: PhysCtx, rollup: boolean): ObjectInput[] {
  const { object: o, path } = input;
  const subs = ctx.model.objects
    .map((object, i): ObjectInput => ({ kind: 'object', object, path: `/objects/${i}` }))
    .filter((s) => s.object.supertype === o.id && s.object.layers.includes('logical'))
    .sort((a, b) => (a.object.id < b.object.id ? -1 : 1));
  if (o.physicalization?.history) ctx.invalid(`${path}/physicalization/history`, o.id, `${o.id} keeps history (${o.physicalization.history}) with ${o.physicalization.pattern}, which STC cannot physicalize yet.`, `Turn off history on ${o.id} for now, or give it pattern 1:1.`, physicalizationFix(ctx.model, `${path}/physicalization/history`, `Turn off history on ${o.id}`));
  if (!subs.length) ctx.invalid(`${path}/physicalization/pattern`, o.id, `${o.id} uses ${o.physicalization?.pattern}, but no logical object has it as supertype.`, `Set supertype ${o.id} on its subtypes, or give ${o.id} pattern 1:1.`);
  for (const { object: s, path: sp } of subs) {
    const p = s.physicalization;
    if (p && p.pattern !== '1:1') ctx.invalid(`${sp}/physicalization/pattern`, s.id, `${s.id} is physicalized by its supertype's ${o.physicalization?.pattern}; its own pattern can only be 1:1.`, `Set the pattern of ${s.id} to 1:1.`, physicalizationFix(ctx.model, `${sp}/physicalization/pattern`, `Set the pattern of ${s.id} to 1:1`, '1:1'));
    // D68: under rollup the supertype's history decides; a split subtype's own history waits for #155.
    if (p?.history && rollup) ctx.ignored(`${sp}/physicalization/history`, s.id, `${s.id} keeps history (${p.history}) but is rolled up into ${o.id}'s table, so ${o.id}'s history setting decides for it.`, `Turn off history on ${s.id}; set it on ${o.id} instead.`, physicalizationFix(ctx.model, `${sp}/physicalization/history`, `Turn off history on ${s.id}`));
    if (p?.history && !rollup) ctx.invalid(`${sp}/physicalization/history`, s.id, `${s.id} keeps history (${p.history}) under ${o.id}'s subtype.split, which STC cannot physicalize yet.`, `Turn off history on ${s.id} for now.`, physicalizationFix(ctx.model, `${sp}/physicalization/history`, `Turn off history on ${s.id}`));
    const q = p?.params;
    if (rollup && (q?.partitionBy || q?.clusterBy || q?.tableProperties || q?.surrogateKey || q?.auditColumns || q?.scd2)) {
      ctx.ignored(`${sp}/physicalization/params`, s.id, `${s.id} is rolled up into ${o.id}'s table, so only params.columns apply to it.`, `Remove every param except columns from ${s.id}.`);
    }
  }
  return subs;
}

/** True when `o` gets no table of its own because its supertype's subtype.* pattern realizes it. */
export function realizedBySupertype(o: ModelObject, objects: readonly ModelObject[]): boolean {
  const sup = o.supertype === undefined ? undefined : objects.find((x) => x.id === o.supertype);
  return !!sup?.layers.includes('logical') && !!sup.physicalization?.pattern.startsWith('subtype.');
}

/** One table for the supertype and its subtypes: subtype columns forced nullable, plus a discriminator holding the subtype slug. */
export const subtypeRollup: PatternDef = {
  id: 'subtype.rollup',
  expand(input, ctx) {
    if (input.kind !== 'object') return [];
    const { object: o, path } = input;
    const subs = subtypes(input, ctx, true);
    const t = objectTable(o, path, ctx, 'subtype.rollup');
    const taken = new Set(t.columns.map((c) => c.id));
    const pin = o.physicalization?.params?.discriminatorColumn;
    const discriminator: PhysicalColumn = {
      id: columnId(t.id, 'discriminator', taken),
      name: ctx.name(
        pin ?? physicalName(`${o.id.slice('obj_'.length)}_type`, ctx.model.settings.namingStandard),
        pin !== undefined ? `${path}/physicalization/params/discriminatorColumn` : `${path}/physicalization/pattern`,
        o.id,
      ),
      physicalType: ctx.type({ logicalType: 'string' }, `${path}/physicalization/pattern`, o.id),
      nullable: false,
      role: 'discriminator',
    };
    const extra = [discriminator, ...subs.flatMap((s) => attributeColumns(s.object, s.path, t.id, taken, ctx, true))];
    const at = t.columns.findIndex((c) => c.role === 'audit');
    const columns = at < 0 ? [...t.columns, ...extra] : [...t.columns.slice(0, at), ...extra, ...t.columns.slice(at)];
    return [{ ...t, realizes: [o.id, ...subs.map((s) => s.object.id)], columns }];
  },
};

/** A supertype table plus one table per subtype with its own attributes, keyed by the supertype's key (PK and FK). */
export const subtypeSplit: PatternDef = {
  id: 'subtype.split',
  expand(input, ctx) {
    if (input.kind !== 'object') return [];
    const { object: o, path } = input;
    const subs = subtypes(input, ctx, false);
    const sup = objectTable(o, path, ctx, 'subtype.split');
    const keys = (sup.primaryKey ?? []).flatMap((id) => sup.columns.filter((c) => c.id === id));
    if (!keys.length) ctx.invalid(path, o.id, `${o.id} uses subtype.split, which needs a primary or surrogate key to share with its subtypes.`, `Give ${o.id} a primary key (Key: primary), or set settings.surrogateKey.strategy.`);
    const end: End = {
      end: 'to',
      modelId: ctx.model.model.id,
      foreign: false,
      table: sup,
      keys: keys.map((col) => (col.realizes ? { attr: col.realizes, slug: col.realizes.slice('att_'.length), col } : { slug: `${sup.id.slice('tbl_'.length)}_sk`, col })),
    };
    const tables = subs.map(({ object: s, path: sp }): PhysicalObject => {
      const t = objectTable(s, sp, ctx, 'subtype.split', true);
      const c = { source: s.id, name: s.name, namePath: `${sp}/name`, path: sp, pins: [], pinsPath: '', tableNamePath: '', paramsPath: '' };
      const out = withForeignKey(t, end, c, ctx, false);
      // Key columns first; they carry the supertype key attribute they mirror so relationships can reference them.
      const fk = out.columns.filter((x) => x.role === 'foreignKey').map((x, i) => ({ ...x, ...(end.keys[i]?.attr && { realizes: end.keys[i].attr }) }));
      const columns = [...fk, ...out.columns.filter((x) => x.role !== 'foreignKey')];
      return { ...out, columns, ...(fk.length ? { primaryKey: fk.map((x) => x.id) } : {}) };
    });
    return [sup, ...tables];
  },
};
