import type { ModelObject, ObjectPhysicalization, PhysicalColumn, PhysicalObject } from '@stc/schema';
import type { PatternDef, PatternInput, PhysCtx } from '../engine.js';
import { physicalizationFix } from '../fix.js';
import { physicalName } from '../naming.js';
import { withForeignKey, type End } from './bridge.js';
import { attributeColumns, columnId, keyAttributes, objectTable } from './one-to-one.js';

type ObjectInput = Extract<PatternInput, { kind: 'object' }>;

type ObjectsOf = readonly ModelObject[];

const parentOf = (o: ModelObject, objects: ObjectsOf): ModelObject | undefined => {
  const sup = o.supertype === undefined ? undefined : objects.find((x) => x.id === o.supertype);
  return sup?.layers.includes('logical') ? sup : undefined;
};

/**
 * The root of `o`'s kind tree (D70): its topmost logical supertype, or `o` itself. The root's pattern decides how every
 * level is stored. A supertype loop is SUPERTYPE_INVALID, which the rules report first; the walk stops on one anyway.
 */
export function rootOf(o: ModelObject, objects: ObjectsOf): ModelObject {
  const seen = new Set([o.id]);
  for (let p = parentOf(o, objects); p && !seen.has(p.id); p = parentOf(p, objects)) {
    seen.add(p.id);
    o = p;
  }
  return o;
}

/** `o`'s pattern: the one it sets, else a table per kind for a root with kinds (D78), else 1:1. */
export function patternOf(o: ModelObject, objects: ObjectsOf): ObjectPhysicalization['pattern'] {
  if (o.physicalization) return o.physicalization.pattern;
  return o.layers.includes('logical') && !parentOf(o, objects) && objects.some((k) => k.supertype === o.id && k.layers.includes('logical')) ? 'subtype.split' : '1:1';
}

/**
 * Every logical kind below `o`, depth first in pre-order with siblings by ID (D70), so a middle kind's columns and table
 * come right before its own kinds'. With one level this is the kinds sorted by ID, as before.
 */
function descendants(o: ModelObject, ctx: PhysCtx): ObjectInput[] {
  const all = ctx.model.objects.map((object, i): ObjectInput => ({ kind: 'object', object, path: `/objects/${i}` }));
  const out: ObjectInput[] = [];
  const seen = new Set([o.id]);
  const walk = (id: string): void => {
    const kids = all.filter((s) => s.object.supertype === id && s.object.layers.includes('logical') && !seen.has(s.object.id)).sort((a, b) => (a.object.id < b.object.id ? -1 : 1));
    for (const k of kids) {
      seen.add(k.object.id);
      out.push(k);
      walk(k.object.id);
    }
  };
  walk(o.id);
  return out;
}

/** The kinds the root's pattern realizes, at every level (D70). Their own pattern may only be 1:1 (to carry params). */
function subtypes(input: ObjectInput, ctx: PhysCtx, rollup: boolean): ObjectInput[] {
  const { object: o, path } = input;
  const pattern = patternOf(o, ctx.model.objects);
  const root = rootOf(o, ctx.model.objects);
  // A middle kind under a root without a subtype pattern: the root still decides for its tree (D70, no mixed storage).
  if (root !== o) ctx.invalid(`${path}/physicalization/pattern`, o.id, `${o.id} uses ${pattern}, but it is a kind of ${root.id}, and ${root.id} decides how every kind in its tree is stored.`, `Set the pattern of ${o.id} to 1:1, and set subtype.rollup or subtype.split on ${root.id} instead.`, physicalizationFix(ctx.model, `${path}/physicalization/pattern`, `Set the pattern of ${o.id} to 1:1`, '1:1'));
  const subs = descendants(o, ctx);
  for (const { object: s, path: sp } of subs) {
    const p = s.physicalization;
    if (p && p.pattern !== '1:1') ctx.invalid(`${sp}/physicalization/pattern`, s.id, `${s.id} is stored by ${o.id}'s ${pattern}, and ${o.id} decides how every kind in its tree is stored; its own pattern can only be 1:1.`, `Set the pattern of ${s.id} to 1:1.`, physicalizationFix(ctx.model, `${sp}/physicalization/pattern`, `Set the pattern of ${s.id} to 1:1`, '1:1'));
    // D68: under rollup the root's history decides; under split each kind table versions on its own.
    if (p?.history && rollup) ctx.ignored(`${sp}/physicalization/history`, s.id, `${s.id} keeps history (${p.history}) but is rolled up into ${o.id}'s table, so ${o.id}'s history setting decides for it.`, `Turn off history on ${s.id}; set it on ${o.id} instead.`, physicalizationFix(ctx.model, `${sp}/physicalization/history`, `Turn off history on ${s.id}`));
    const q = p?.params;
    if (rollup && (q?.tableName || q?.partitionBy || q?.clusterBy || q?.tableProperties || q?.surrogateKey || q?.auditColumns || q?.scd2)) {
      ctx.ignored(`${sp}/physicalization/params`, s.id, `${s.id} is rolled up into ${o.id}'s table, so only params.columns apply to it.`, `Remove every param except columns from ${s.id}.`);
    }
  }
  return subs;
}

/**
 * A root with a subtype.* pattern but no kinds (D77): its 1:1 table and one warning, or undefined when it has kinds.
 * The fix writes the physicalization this table is generated from, so applying it changes no table.
 */
function withoutKinds({ object: o, path }: ObjectInput, ctx: PhysCtx): PhysicalObject[] | undefined {
  if (!o.physicalization || rootOf(o, ctx.model.objects) !== o || descendants(o, ctx).length) return undefined;
  const { pattern, params: { discriminatorColumn, ...params } = {}, ...rest } = o.physicalization;
  const physicalization = { ...rest, pattern: '1:1' as const, ...(Object.keys(params).length > 0 && { params }) };
  const what = discriminatorColumn === undefined ? `pattern ${pattern}` : `pattern ${pattern} (with its discriminatorColumn)`;
  ctx.ignored(`${path}/physicalization/pattern`, o.id, `${o.id} has no kinds, so it is stored as 1:1 and its ${what} does not apply.`, `Set the pattern of ${o.id} to 1:1, or set supertype ${o.id} on its kinds.`, [
    { title: `Set the pattern of ${o.id} to 1:1`, ops: [{ op: 'setPhysicalization', target: o.id, physicalization }], physicalize: true },
  ]);
  return [objectTable({ ...o, physicalization }, path, ctx, '1:1')];
}

/** True when `o` gets no table of its own because the subtype.* pattern of its tree's root realizes it (D70). */
export function realizedBySupertype(o: ModelObject, objects: readonly ModelObject[]): boolean {
  const root = rootOf(o, objects);
  return root !== o && patternOf(root, objects).startsWith('subtype.');
}

/**
 * One table for the root and every kind below it (D70): kind columns forced nullable, in tree order, plus a
 * discriminator holding the kind's slug. A row may stop at a middle level, so any non-root kind is a valid value.
 */
export const subtypeRollup: PatternDef = {
  id: 'subtype.rollup',
  expand(input, ctx) {
    if (input.kind !== 'object') return [];
    const alone = withoutKinds(input, ctx);
    if (alone) return alone;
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
    const at = t.columns.findIndex((c) => c.role === 'validFrom' || c.role === 'audit');
    const columns = at < 0 ? [...t.columns, ...extra] : [...t.columns.slice(0, at), ...extra, ...t.columns.slice(at)];
    return [{ ...t, realizes: [o.id, ...subs.map((s) => s.object.id)], columns }];
  },
};

/**
 * The root's table plus one table per kind at every level with its own attributes (D70), each linked by FK to its
 * direct parent's table. Every level carries the same entity key, minted by the root: its primary key, or its
 * business key when the root keeps history (its primary key then names one version). A kind links to its parent by
 * the parent's copy of that key, so a versioned middle kind (keyed by its own surrogate) is still linked by the
 * stable entity key. A kind without history takes the link as its primary key; one with history versions on its own
 * surrogate key (D68).
 */
export const subtypeSplit: PatternDef = {
  id: 'subtype.split',
  expand(input, ctx) {
    if (input.kind !== 'object') return [];
    const alone = withoutKinds(input, ctx);
    if (alone) return alone;
    const { object: o, path } = input;
    const subs = subtypes(input, ctx, false);
    const sup = objectTable(o, path, ctx, 'subtype.split');
    const versioned = !!o.physicalization?.history;
    const keys = versioned
      ? sup.columns.filter((c) => c.realizes !== undefined && keyAttributes(o).some((a) => a.id === c.realizes))
      : (sup.primaryKey ?? []).flatMap((id) => sup.columns.filter((c) => c.id === id));
    if (!keys.length && versioned) ctx.invalid(path, o.id, `${o.id} keeps history with subtype.split, so its subtypes link to it by its business key, and it has none.`, `Give ${o.id} a primary key (Key: primary).`);
    else if (!keys.length) ctx.invalid(path, o.id, `${o.id} stores a table per kind (subtype.split${o.physicalization ? '' : ', the default for an object with kinds'}), which needs a primary or surrogate key to share with its kinds.`, `Give ${o.id} a primary key (Key: primary), or set settings.surrogateKey.strategy.`);
    const rootEnd: End = {
      end: 'to',
      modelId: ctx.model.model.id,
      foreign: false,
      table: sup,
      keys: keys.map((col) => (col.realizes ? { attr: col.realizes, slug: col.realizes.slice('att_'.length), col } : { slug: `${sup.id.slice('tbl_'.length)}_sk`, col })),
    };
    // Each kind's own End: its table and its copy of the entity key (the FK columns linking it to its parent).
    const ends = new Map<string, End>([[o.id, rootEnd]]);
    const tables = subs.map(({ object: s, path: sp }): PhysicalObject => {
      const end = ends.get(s.supertype ?? '') ?? rootEnd;
      const t = objectTable(s, sp, ctx, 'subtype.split', true);
      const c = { source: s.id, name: s.name, namePath: `${sp}/name`, path: sp, pins: [], pinsPath: '', tableNamePath: '', paramsPath: '' };
      const out = withForeignKey(t, end, c, ctx, false, 0);
      // Key columns first; they carry the root key attribute they mirror so relationships can reference them.
      const fk = out.columns.filter((x) => x.role === 'foreignKey').map((x, i) => ({ ...x, ...(end.keys[i]?.attr && { realizes: end.keys[i].attr }) }));
      const sk = out.columns.filter((x) => x.role === 'surrogateKey');
      const columns = [...sk, ...fk, ...out.columns.filter((x) => x.role !== 'surrogateKey' && x.role !== 'foreignKey')];
      // With history and no surrogate key, the link repeats per version, so valid-from joins it (SCD2_NO_SURROGATE).
      const from = out.columns.find((x) => x.role === 'validFrom');
      const primaryKey = sk.length ? sk : from ? [...fk, from] : fk;
      const table = { ...out, columns, ...(fk.length || sk.length ? { primaryKey: primaryKey.map((x) => x.id) } : {}) };
      ends.set(s.id, { ...end, table, keys: end.keys.map((k, i) => ({ ...k, col: fk[i] ?? k.col })) });
      return table;
    });
    return [sup, ...tables];
  },
};
