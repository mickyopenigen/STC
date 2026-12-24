import type { Attribute, Cardinality, ModelDoc, ModelObject, PhysicalColumn, PhysicalObject, Settings } from '@stc/schema';
import { diff } from '../diff/diff.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { parseRef } from '../ids/refs.js';
import { uniqueId } from '../ids/slug.js';
import { modelRules } from '../model/rules.js';
import type { RegistryView } from '../registry/view.js';
import { diag, withDiagnosticLevels, type Diagnostic, type Fix } from '../validate/codes.js';
import { physicalizationFix } from './fix.js';
import { namePins, unpinOps } from './pins.js';
import { namingProblem, physicalName } from './naming.js';
import { bridge, pinMatches, withForeignKey, type BridgeInput, type Connection, type End } from './patterns/bridge.js';
import { keyAttributes, oneToOne } from './patterns/one-to-one.js';
import { patternOf, realizedBySupertype, rootOf, subtypeRollup, subtypeSplit } from './patterns/subtype.js';
import { shareOrRename, type Linked } from './shared.js';
import { physicalType, type TypedValue } from './types.js';

/** Stamped into generatedBy; keep equal to packages/core/package.json "version" (checked by a test). */
export const ENGINE_VERSION = '0.0.0';

/** What a pattern may use. Diagnostics go to `diags`; `name`/`type`/`invalid` report on the driving logical element. */
export interface PhysCtx {
  readonly model: ModelDoc;
  readonly engineVersion: string;
  readonly diags: Diagnostic[];
  /** `tbl_<slug>`, numeric suffix on collision. */
  tableId(slug: string): string;
  /** Returns `name`; NAMING_VIOLATION (or NAMING_STYLE for case only) when it breaks settings.namingStandard. */
  name(name: string, path: string, objectId: string): string;
  /** Physical type for the model's target; PHYS_PARAM_INVALID when unmapped. */
  type(t: TypedValue, path: string, objectId: string): string;
  /** PHYS_PARAM_INVALID with the specific remedy, and fixes when one is machine-applicable. */
  invalid(path: string, objectId: string, message: string, hint: string, fixes?: Fix[]): void;
  /** PHYS_PARAM_IGNORED: a param that does not apply to the pattern, or a subtype.* pattern without kinds; generation proceeds without it. */
  ignored(path: string, objectId: string, message: string, hint: string, fixes?: Fix[]): void;
  /** The object/relationship `params[key]`, else `settings[key]` (#85), with the pointer it came from ('' for a link param). */
  setting<K extends OverridableSetting>(key: K, params: Partial<Pick<Settings, K>> | undefined, paramsPath: string): { value: Settings[K]; path: string };
}

/** Settings an object or relationship may override in its physicalization params (#85). */
export type OverridableSetting = 'surrogateKey' | 'auditColumns' | 'scd2' | 'fkReferences';

const PHYSICALIZE: Fix = { title: 'Run stc physicalize', ops: [], physicalize: true };

export type PatternInput = { kind: 'object'; object: ModelObject; path: string } | BridgeInput;

/** Pattern registry entry. Object patterns take `object` inputs; bridge takes `bridge` inputs. */
export interface PatternDef {
  id: string;
  expand(input: PatternInput, ctx: PhysCtx): PhysicalObject[];
}

export const PATTERNS: readonly PatternDef[] = [oneToOne, bridge, subtypeRollup, subtypeSplit];

export interface PhysicalizeResult {
  /** Sorted by ID. */
  physical: PhysicalObject[];
  /** Naming and param diagnostics, and REF_CROSS_UNRESOLVED for owned links whose ends do not resolve; settings.diagnostics applied. */
  diagnostics: Diagnostic[];
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Pure and deterministic: logical objects (conceptual-only ones are skipped) -> pattern tables; relationships ->
 * FK columns on the `to` table, or a bridge; registry links owned by this model (D44) -> the same, reading the
 * other model's keys through `registry`. Assumes the model passed the structural rules.
 */
export function physicalize(model: ModelDoc, registry?: RegistryView, patterns: readonly PatternDef[] = PATTERNS): PhysicalizeResult {
  const pattern = (id: string): PatternDef => {
    const p = patterns.find((x) => x.id === id);
    if (!p) throw new Error(`physicalize: no pattern ${id}`);
    return p;
  };
  const ctx = context(model);
  const tables = objectTables(model, ctx, pattern);
  const foreign = new Map<string, PhysicalObject[]>();
  const tablesOf = (m: ModelDoc): PhysicalObject[] => {
    if (m.model.id === model.model.id) return tables;
    // In full, since its keys may hold FK columns; without the registry, so it cannot recurse. Their diagnostics are theirs.
    if (!foreign.has(m.model.id)) foreign.set(m.model.id, physicalize(m, undefined, patterns).physical);
    return foreign.get(m.model.id) ?? [];
  };
  // keyObject: whose keys the table carries (the supertype for a rolled-up subtype).
  const endOf = (end: End['end'], m: ModelDoc, objectId: string): Omit<End, 'keys'> & { object: ModelObject; keyObject: ModelObject } | undefined => {
    const object = m.objects.find((o) => o.id === objectId);
    const table = tablesOf(m).find((t) => t.realizes.includes(objectId));
    const keyObject = m.objects.find((o) => o.id === table?.realizes[0]);
    return object && table && keyObject ? { end, modelId: m.model.id, foreign: m !== model, table, object, keyObject } : undefined;
  };

  // Per table, where its next generated FK column goes: after its key columns (surrogate, subtype link, primary-key
  // attributes) and the FK columns generated before it (#223).
  const fkAt = new Map<string, number>();
  type Declared = { a: Attribute; path: string };
  // Declared FK attribute -> the key attribute it takes its value from (undefined: a surrogate key), to find key loops.
  const inherits = new Map<string, { from: string | undefined; path: string }>();
  // What generated each FK, for the columns that would share a name.
  const links = new Map<string, Linked>();
  // Tables a relationship error already reports as having no key.
  const unkeyed = new Set<string>();
  const connect = (c: Connection & { cardinality: Cardinality; toOptional: boolean | undefined; bridged: boolean; declared: readonly Declared[]; from: ReturnType<typeof endOf>; to: ReturnType<typeof endOf> }): void => {
    if (!c.from || !c.to) return; // a conceptual-only end has no table
    // Override -> setting -> surrogateKey; a target without a surrogate is referenced by its key attributes, and one
    // without key attributes by its surrogate whatever the setting.
    const refs = ctx.setting('fkReferences', c.params, c.paramsPath).value ?? 'surrogateKey';
    const withKeys = (e: NonNullable<typeof c.from>): End | undefined => {
      // A table with history repeats its key attributes per version, so an FK onto them is not unique on its own (Mike, #86).
      const versioned = (): void => {
        if (!e.table.columns.some((x) => x.role === 'validFrom')) return;
        if (c.declared.some((d) => d.a.keyRole === 'primary')) {
          // Part of the child's key (D75): only the business key identifies the parent, so a surrogate key is no remedy.
          const child = c.to!.object.id;
          const [join, hint] = c.to!.table.columns.some((x) => x.role === 'validFrom')
            ? [`match on the key and filter both tables to the same point in time`, `Join on the key, and apply the valid-from/valid-to filters for the same point in time to both tables.`]
            : [`match on the key and pick one version of ${e.object.id}, the current one or the one valid on a date`, `Join on the key, and filter ${e.object.id} to its current version or to the one valid on a date.`];
          ctx.diags.push(diag('SCD2_FK_BUSINESS_KEY', c.path, c.source, `${c.source} makes the key of ${e.object.id} part of the key of ${child}, and ${e.object.id} keeps history (scd2), so that key repeats once per version. That is the right reference for a key; to join the two, ${join}.`, hint));
          return;
        }
        ctx.diags.push(diag('SCD2_FK_BUSINESS_KEY', c.path, c.source, `${c.source} references the history (scd2) table of ${e.object.id} by its primary-key attributes rather than its surrogate key, and they repeat across versions; give ${e.object.id} a surrogate key (or set fkReferences to surrogateKey), or join on the key attributes with the valid-from/valid-to filters applied to both tables.`, `Give ${e.object.id} a surrogate key, or apply bi-temporal filters on both sides of the join.`));
      };
      const sk = e.table.columns.find((x) => x.role === 'surrogateKey');
      const bySk = (col: PhysicalColumn): End => ({ ...e, keys: [{ slug: `${e.table.id.slice('tbl_'.length)}_sk`, col }] });
      if (sk && refs === 'surrogateKey') return bySk(sk);
      // A subtype.split subtype table is keyed by its supertype's key, held in the FK its own object realizes.
      const inherited = e.table.foreignKeys?.find((f) => f.realizes === e.object.id);
      if (inherited) {
        versioned();
        return {
          ...e,
          keys: inherited.columns.flatMap((id) => e.table.columns.filter((x) => x.id === id)).map((col) =>
            col.realizes ? { attr: col.realizes, slug: col.realizes.slice('att_'.length), col } : { slug: `${e.table.id.slice('tbl_'.length)}_sk`, col },
          ),
        };
      }
      const keys = keyAttributes(e.keyObject).flatMap((a) => {
        const col = e.table.columns.find((x) => x.realizes === a.id);
        return col ? [{ attr: a.id, slug: a.id.slice('att_'.length), col }] : [];
      });
      if (keys.length) {
        versioned();
        return { ...e, keys };
      }
      if (sk) return bySk(sk);
      if (!e.foreign) unkeyed.add(e.table.id);
      ctx.invalid(c.path, c.source, noKeyMessage(c.source, e.object.id), `Give ${e.object.id} a primary key (Key: primary) or a surrogate-key strategy.`);
      return undefined;
    };
    const from = withKeys(c.from);
    const to = c.bridged ? withKeys(c.to) : { ...c.to, keys: [] };
    if (!from || !to) return;
    links.set(c.source, { ...c, from: { ...c.from, ...from }, to: { ...c.to, ...to } });
    if (c.tableName !== undefined && !c.bridged) {
      ctx.ignored(c.tableNamePath, c.source, `${c.source} pins tableName, which only applies to pattern bridge.`, `Remove tableName from ${c.source}, or set its pattern to bridge.`, physicalizationFix(model, c.tableNamePath, `Remove tableName from ${c.source}`));
    }
    if (c.params?.auditColumns !== undefined && !c.bridged) {
      ctx.ignored(c.paramsPath && `${c.paramsPath}/auditColumns`, c.source, `${c.source} sets auditColumns, which only applies to pattern bridge.`, `Remove auditColumns from ${c.source}, or set its pattern to bridge.`, physicalizationFix(model, `${c.paramsPath}/auditColumns`, `Remove auditColumns from ${c.source}`));
    }
    c.pins.forEach((p, k) => {
      const e = p.end === 'from' ? from : to;
      const what = p.attr ?? 'surrogate key';
      if (!c.bridged && p.end === 'to') {
        ctx.ignored(`${c.pinsPath}/${k}`, c.source, `${c.source} pins a to-end FK column, which only applies to pattern bridge.`, 'Remove this pin, or set the pattern to bridge.', physicalizationFix(model, `${c.pinsPath}/${k}`, `Remove the to-end pin from ${c.source}`));
      } else if (!e.keys.some((key) => pinMatches(p, e, key.attr))) {
        ctx.invalid(`${c.pinsPath}/${k}`, c.source, `Pinned FK column ${what} (${p.end}) is not what the ${p.end} end of ${c.source} references (see fkReferences).`, `Pin a column the ${p.end} end references, or remove this pin.`, physicalizationFix(model, `${c.pinsPath}/${k}`, `Remove the ${what} pin from ${c.source}`));
      } else if (c.pins.slice(0, k).some((q) => q.end === p.end && q.attr === p.attr)) {
        ctx.invalid(`${c.pinsPath}/${k}`, c.source, `FK column ${what} (${p.end}) of ${c.source} is pinned twice.`, 'Remove this second pin.', physicalizationFix(model, `${c.pinsPath}/${k}`, `Remove the second ${what} pin from ${c.source}`));
      }
    });
    // Declared FK attributes (D43; the rules put them on the `to` object): each takes the place of one derived FK column.
    const declared = c.declared.flatMap(({ a, path }) => {
      const want = a.fkOf?.attr;
      const key = want !== undefined ? from.keys.find((k) => k.attr === want) : from.keys.length === 1 ? from.keys[0] : undefined;
      const column = to.table.columns.find((x) => x.realizes === a.id);
      const bad = (at: string, message: string): [] => (ctx.diags.push(diag('FK_ATTRIBUTE_INVALID', at, a.id, message)), []);
      if (!key || !column) {
        // The attribute holds the business key, but the parent has a surrogate key now (often from turning history on).
        if (column && !c.bridged && want !== undefined && refs === 'surrogateKey' && keyAttributes(c.from!.keyObject).some((x) => x.id === want)) {
          const parent = c.from!.object.id;
          ctx.diags.push(diag('FK_ATTRIBUTE_INVALID', `${path}/fkOf`, a.id, `${a.id} holds ${want}, but ${c.source} references the surrogate key of ${parent}.`, `Set fkReferences of ${c.source} to businessKey, or remove fkOf from ${a.id}.`, [
            { title: `Reference the primary-key attributes of ${parent}`, ops: [{ op: 'setPhysicalization', target: c.source, physicalization: { params: { ...c.params, fkReferences: 'businessKey' } } }], physicalize: true },
          ]));
          return [];
        }
        const keys = from.keys.map((k) => k.attr ?? 'its surrogate key').join(', ');
        return bad(`${path}/fkOf`, `${a.id} declares an FK column of ${c.source}, whose from end references ${keys}; set fkOf.attr to one of those key attributes (or omit it for a single key), see fkReferences.`);
      }
      if (column.physicalType !== key.col.physicalType) {
        return bad(`${path}/logicalType`, `${a.id} is ${column.physicalType} but the key it references is ${key.col.physicalType}; change its logicalType (or physicalType override) to match.`);
      }
      inherits.set(a.id, { from: key.attr, path });
      return [{ end: 'from' as const, ...(key.attr !== undefined && { attr: key.attr }), name: column.name, column, path }];
    });
    declared.forEach((d, k) => {
      if ([...c.pins, ...declared.slice(0, k)].some((p) => pinMatches(p, from, d.attr))) {
        ctx.diags.push(diag('FK_ATTRIBUTE_INVALID', `${d.path}/fkOf`, d.column.realizes ?? c.source, `FK column ${d.attr ?? 'surrogate key'} of ${c.source} is already declared or pinned; keep one.`));
      }
    });
    if (c.bridged) {
      tables.push(...pattern('bridge').expand({ ...c, kind: 'bridge', from, to }, ctx));
    } else if (c.cardinality === 'M:N') {
      ctx.invalid(c.path, c.source, `${c.source} is M:N, so pattern fk cannot carry it; use bridge or omit the pattern.`, `Omit the pattern of ${c.source} (M:N defaults to bridge), or change its cardinality to 1:N.`);
    } else if (to.foreign) {
      ctx.invalid(c.path, c.source, `${c.source} puts FK columns on ${c.to.object.id}, which is not in the owner model ${model.model.id}.`, `Make the model that holds ${c.to.object.id} the owner of ${c.source}, or set its pattern to bridge.`);
    } else {
      // FK columns go on the `to` (many) side; NOT NULL only when every `to` must relate to a `from` (D58)
      // and every row is a `to` (not so for a subtype rolled up into its supertype's table).
      const isKey = new Set(keyAttributes(c.to.keyObject).map((a) => a.id));
      const at = fkAt.get(to.table.id) ?? to.table.columns.reduce((n, x, i) => (x.role === 'surrogateKey' || x.role === 'foreignKey' || isKey.has(x.realizes ?? '') ? i + 1 : n), 0);
      const next = withForeignKey(to.table, from, { ...c, pins: [...declared, ...c.pins] }, ctx, c.toOptional !== false || c.to.keyObject !== c.to.object, at);
      fkAt.set(next.id, at + next.columns.length - to.table.columns.length);
      tables.splice(tables.indexOf(to.table), 1, next);
      // The declared columns now have their FK column IDs; FKs already built onto this table (its own included) follow.
      const ids = new Map(declared.map((d) => [d.column.id, next.columns.find((x) => x.realizes === d.column.realizes)!.id]));
      const follow = (id: string): string => ids.get(id) ?? id;
      tables.forEach((t, i) => {
        if (!t.foreignKeys?.some((f) => f.references.table === next.id && f.references.columns.some((id) => ids.has(id)))) return;
        const foreignKeys = t.foreignKeys.map((f) => {
          const [first, ...rest] = f.references.columns;
          return f.references.table === next.id ? { ...f, references: { ...f.references, columns: [follow(first), ...rest.map(follow)] as [string, ...string[]] } } : f;
        });
        tables[i] = { ...t, foreignKeys };
      });
    }
  };

  const declared = model.objects.flatMap((o, i) => o.attributes.flatMap((a, j) => (a.fkOf ? [{ a, path: `/objects/${i}/attributes/${j}` }] : [])));
  model.relationships
    .map((r, i) => ({ r, path: `/relationships/${i}` }))
    .sort((a, b) => byId(a.r, b.r))
    .forEach(({ r, path }) =>
      connect({
        source: r.id,
        name: r.name,
        namePath: `${path}/name`,
        path,
        pins: r.physicalization?.params?.fkColumns ?? [],
        pinsPath: `${path}/physicalization/params/fkColumns`,
        tableName: r.physicalization?.params?.tableName,
        tableNamePath: `${path}/physicalization/params/tableName`,
        params: r.physicalization?.params,
        paramsPath: `${path}/physicalization/params`,
        cardinality: r.cardinality,
        toOptional: r.toOptional,
        bridged: r.physicalization?.pattern === 'bridge' || r.cardinality === 'M:N', // D62: M:N defaults to bridge
        declared: declared.filter((d) => d.a.fkOf?.relationship === r.id),
        from: endOf('from', model, r.from),
        to: endOf('to', model, r.to),
      }),
    );

  for (const l of [...(registry?.doc.links ?? [])].sort(byId)) {
    if (l.physicalization?.owner !== model.model.id) continue;
    const ends = (['from', 'to'] as const).map((end) => {
      const { modelId, id } = parseRef(l[end]);
      const m = modelId === model.model.id ? model : registry?.model(modelId ?? '');
      if (!m?.objects.some((o) => o.id === id)) {
        ctx.diags.push(diag('REF_CROSS_UNRESOLVED', '', l.id, `Registry link ${l.id} ${end} ${l[end]} does not resolve, so it was not physicalized.`, `Point ${l.id} ${end} at an object that exists, in registry.json.`));
        return null;
      }
      return endOf(end, m, id);
    });
    if (ends[0] === null || ends[1] === null) continue;
    connect({
      source: l.id,
      name: l.relationship,
      namePath: '',
      path: '',
      pins: l.physicalization.params?.fkColumns ?? [],
      pinsPath: '',
      tableName: l.physicalization.params?.tableName,
      tableNamePath: '',
      params: l.physicalization.params,
      paramsPath: '',
      cardinality: l.cardinality,
      toOptional: l.toOptional,
      bridged: (l.physicalization.pattern ?? (l.cardinality === 'M:N' ? 'bridge' : 'fk')) === 'bridge',
      declared: [],
      from: ends[0],
      to: ends[1],
    });
  }

  shareOrRename(model, tables, foreign, links, ctx);
  keyLoops(inherits, ctx);
  duplicates(model, tables, ctx);
  emptyTables(model, tables, ctx);
  keylessTables(model, tables, unkeyed, ctx);
  return { physical: tables.sort(byId), diagnostics: withDiagnosticLevels(model.settings.diagnostics, ctx.diags) };
}

function context(model: ModelDoc): PhysCtx {
  const taken = new Set<string>();
  const diags: Diagnostic[] = [];
  return {
    model,
    engineVersion: ENGINE_VERSION,
    diags,
    tableId(slug) {
      const id = uniqueId('tbl', slug, taken);
      taken.add(id);
      return id;
    },
    name(name, path, objectId) {
      const p = namingProblem(name, model.settings.namingStandard);
      if (p) diags.push(diag(p.code, path, objectId, `Physical name ${p.problem} (settings.namingStandard).`, ...namingRemedy(model, name, path, objectId)));
      return name;
    },
    type(t, path, objectId) {
      const out = physicalType(t, model.settings);
      if (out !== undefined) return out;
      const target = model.settings.targets?.[0] ?? 'databricks';
      diags.push(diag('PHYS_PARAM_INVALID', path, objectId, `No ${target} type for ${t.logicalType}.`, `Add settings.typeMapping.${target}.${t.logicalType}, or use another logical type.`));
      return t.logicalType;
    },
    invalid(path, objectId, message, hint, fixes) {
      diags.push(diag('PHYS_PARAM_INVALID', path, objectId, message, hint, fixes));
    },
    setting(key, params, paramsPath) {
      const own = params?.[key];
      return own !== undefined ? { value: own, path: paramsPath && `${paramsPath}/${key}` } : { value: model.settings[key], path: `/settings/${key}` };
    },
    ignored(path, objectId, message, hint, fixes) {
      diags.push(diag('PHYS_PARAM_IGNORED', path, objectId, `${message} It is ignored.`, hint, fixes));
    },
  };
}

/** Hint and fixes for a name that breaks the standard: a pinned name can follow the logical name again, or be re-pinned in conforming form. */
function namingRemedy(model: ModelDoc, name: string, path: string, objectId: string): [string, Fix[]] {
  if (path.startsWith('/settings/')) return [`Change ${path.slice(1).replace(/\//g, '.')} or settings.namingStandard.`, []];
  if (!path.includes('/physicalization/')) return [`Rename ${objectId}, or pin a conforming physical name in its physicalization params.`, []];
  // Table, column and FK column pins can go. The generated name may clash with another, so the batch must physicalize.
  const pins = namePins(model).filter((p) => p.path === path);
  const follow: Fix[] = pins.length ? [{ title: `Follow the logical name instead of "${name}"`, ops: unpinOps(model, pins), physicalize: 'required' }] : [];
  const pin = pins.length ? 'Follow the logical name (in a terminal: stc unpin), or pin' : 'Pin';
  const conforming = physicalName(name, model.settings.namingStandard);
  if (conforming === name || namingProblem(conforming, model.settings.namingStandard)) return [`${pin} a name that follows settings.namingStandard.`, follow];
  return [`${pin} "${conforming}" instead.`, [...follow, ...physicalizationFix(model, path, `Pin "${conforming}" instead of "${name}"`, conforming)]];
}

/** Tables for logical objects, in object-ID order so collision suffixes are stable. */
function objectTables(model: ModelDoc, ctx: PhysCtx, pattern: (id: string) => PatternDef): PhysicalObject[] {
  return model.objects
    .map((object, i) => ({ object, path: `/objects/${i}` }))
    .filter(({ object }) => object.layers.includes('logical') && !realizedBySupertype(object, model.objects))
    .sort((a, b) => byId(a.object, b.object))
    .flatMap(({ object, path }) => pattern(patternOf(object, model.objects)).expand({ kind: 'object', object, path }, ctx));
}

/** Key attributes that inherit from each other in a loop (D75). One naming itself is a self-reference that shares part of the key: fine. */
function keyLoops(inherits: ReadonlyMap<string, { from: string | undefined; path: string }>, ctx: PhysCtx): void {
  const seen = new Set<string>();
  for (const start of [...inherits.keys()].sort()) {
    const chain: string[] = [];
    let id: string | undefined = start;
    for (; id !== undefined && !seen.has(id); id = inherits.get(id)?.from) {
      seen.add(id);
      chain.push(id);
    }
    if (id === undefined || !chain.includes(id) || inherits.get(id)!.from === id) continue; // it ends at a value, joins a chain already walked, or names itself
    const loop = [...chain.slice(chain.indexOf(id)), id].join(' -> ');
    ctx.diags.push(diag('FK_ATTRIBUTE_LOOP', `${inherits.get(id)!.path}/fkOf`, id, `${id} takes its value from itself through fkOf (${loop}), so no table assigns it first.`));
  }
}

/** A generated FK column named like a plain attribute: that attribute may be the FK column, which only the author knows. */
function declareRemedy(model: ModelDoc, tables: readonly PhysicalObject[], t: PhysicalObject, name: string): [string, Fix[]] | undefined {
  const same = t.columns.filter((c) => c.name.toLowerCase() === name.toLowerCase());
  const col = same.find((c) => c.role === 'foreignKey' && c.realizes === undefined);
  const plain = same.find((c) => c.role === undefined && c.realizes !== undefined);
  const f = col && t.foreignKeys?.find((x) => x.columns.includes(col.id));
  const r = model.relationships.find((x) => x.id === f?.realizes);
  if (!plain || !col || !f || !r || same.length !== 2 || plain.physicalType !== col.physicalType) return undefined;
  // Nor for a pinned name (declaring it too would be an error), or an attribute of another object in a rolled-up table.
  const a = model.objects.find((o) => o.id === r.to)?.attributes.find((x) => x.id === plain.realizes);
  // Nor, for a link from an object to itself or within its tree of kinds, the row's own key, which is not the row it points at.
  const root = (id: string): ModelObject | undefined => model.objects.filter((o) => o.id === id).map((o) => rootOf(o, model.objects))[0];
  if (!a || (a.keyRole === 'primary' && root(r.from) === root(r.to)) || r.physicalization?.params?.fkColumns?.some((p) => p.name.toLowerCase() === name.toLowerCase())) return undefined;
  const attr = tables.find((x) => x.id === f.references.table)?.columns.find((x) => x.id === f.references.columns[f.columns.indexOf(col.id)])?.realizes;
  return [
    `If ${a.id} is the foreign key of ${r.id}, declare it as that; otherwise rename it, or pin a different physical name.`,
    [{ title: `Make ${a.id} the foreign key of ${r.id}`, ops: [{ op: 'updateAttribute', id: a.id, set: { fkOf: { relationship: r.id, ...(attr !== undefined && { attr }) } } }], physicalize: true }],
  ];
}

/** Whether a relationship or registry link generated a column of this name; a split kind's key column has no name setting. */
const generatedFk = (t: PhysicalObject, name: string): boolean =>
  t.columns.some((c) => c.name.toLowerCase() === name.toLowerCase() && !c.realizes && t.foreignKeys?.some((f) => f.columns.includes(c.id) && !f.realizes.startsWith('obj_')));

/** Table names are unique per model and column names per table (case-insensitive, as in Databricks). */
function duplicates(model: ModelDoc, tables: readonly PhysicalObject[], ctx: PhysCtx): void {
  const source = (t: PhysicalObject): [string, string] => {
    const src = t.realizes[0];
    const i = src.startsWith('obj_') ? model.objects.findIndex((o) => o.id === src) : model.relationships.findIndex((r) => r.id === src);
    return [i < 0 ? '' : `/${src.startsWith('obj_') ? 'objects' : 'relationships'}/${i}`, src];
  };
  const check = (names: readonly string[], what: string, t: PhysicalObject, remedy?: (name: string) => [string, Fix[]] | undefined): void => {
    const seen = new Set<string>();
    for (const n of names) {
      if (seen.has(n.toLowerCase())) ctx.diags.push(diag('NAMING_VIOLATION', ...source(t), `Physical ${what} name "${n}" is used twice.`, ...(remedy?.(n) ?? ['Rename one of the two logical elements, or pin a different physical name.', []] as [string, Fix[]])));
      seen.add(n.toLowerCase());
    }
  };
  for (const t of tables) check(t.columns.map((c) => c.name), `column (in ${t.id})`, t, (n) => declareRemedy(model, tables, t, n) ?? (generatedFk(t, n) ? ['Name the foreign key column under Foreign key column names on the relationship, or rename the attribute.', []] : undefined));
  const seen = new Set<string>();
  for (const t of tables) {
    if (seen.has(t.name.toLowerCase())) check([t.name, t.name], 'table', t);
    seen.add(t.name.toLowerCase());
  }
}

/**
 * A table without columns is not valid DDL (D78). A table per kind is left out: it is only empty when the parent has no
 * key to share, which is already reported on the parent.
 */
function emptyTables(model: ModelDoc, tables: readonly PhysicalObject[], ctx: PhysCtx): void {
  for (const t of tables) {
    const i = model.objects.findIndex((o) => o.id === t.realizes[0]);
    const o = model.objects[i];
    if (t.columns.length || !o || t.generatedBy.pattern === 'subtype.split') continue;
    const root = rootOf(o, model.objects);
    const other = root === o ? `if ${o.id} is a kind of another object, set its supertype` : `store the kinds of ${root.id} as a table per kind (pattern subtype.split), so ${o.id} gets its key`;
    ctx.diags.push(diag('TABLE_NO_COLUMNS', `/objects/${i}`, o.id, `${o.id} has no attributes, so its table would have no columns.`, `Add an attribute to ${o.id}, or ${other}.`));
  }
}

/** What a relationship to a table without a key is reported with. */
export const noKeyMessage = (source: string, objectId: string): string => `${source} references ${objectId}, which has no primary key or surrogate key; add a key attribute or a settings.surrogateKey strategy.`;

/** The model's kind of surrogate key for `o`, else a number, as for history. None when its column name is unusable or one of `taken`. */
export function surrogateKeyFix(model: ModelDoc, o: ModelObject, taken: readonly string[]): Fix[] {
  const p = o.physicalization;
  const standard = model.settings.surrogateKey;
  const strategy = standard && standard.strategy !== 'none' ? standard.strategy : 'identity';
  const surrogateKey = { ...standard, ...p?.params?.surrogateKey, strategy };
  const name = surrogateKey.name ?? physicalName(`${o.name} sk`, model.settings.namingStandard);
  if (taken.some((c) => c.toLowerCase() === name.toLowerCase()) || namingProblem(name, model.settings.namingStandard)?.code === 'NAMING_VIOLATION') return [];
  return [{ title: `Give ${o.name} a surrogate key that your load fills`, ops: [{ op: 'setPhysicalization', target: o.id, physicalization: { pattern: patternOf(o, model.objects), ...p, params: { ...p?.params, surrogateKey } } }], physicalize: true }];
}

/**
 * A table without a primary key (D84). Left out where another diagnostic reports the same cause: no columns, history or a
 * table per kind without a key (both errors, the latter on the parent), and `reported`, the tables a relationship points at.
 */
function keylessTables(model: ModelDoc, tables: readonly PhysicalObject[], reported: ReadonlySet<string>, ctx: PhysCtx): void {
  for (const t of tables) {
    if (t.primaryKey?.length || !t.columns.length || t.generatedBy.pattern === 'subtype.split' || t.columns.some((c) => c.role === 'validFrom') || reported.has(t.id)) continue;
    const i = model.objects.findIndex((o) => o.id === t.realizes[0]);
    const o = model.objects[i];
    if (!o) continue;
    const fixes: Fix[] = [];
    // One alternate key is a key already; with several, or one that may be empty, only the author knows.
    const alternates = o.attributes.filter((a) => a.keyRole === 'alternate');
    const [only] = alternates;
    if (only && alternates.length === 1 && only.nullable !== true) {
      fixes.push({ title: `Make ${only.name} the primary key of ${o.name}`, ops: [{ op: 'updateAttribute', id: only.id, set: { keyRole: 'primary' } }], physicalize: true });
    }
    fixes.push(...surrogateKeyFix(model, o, t.columns.map((c) => c.name)));
    ctx.diags.push(diag('TABLE_NO_PRIMARY_KEY', `/objects/${i}`, o.id, `${o.name} has no primary key, so nothing in its table tells one row from another.`, `Set Key to Primary on the attribute (or attributes) that identify one row, and add one if it is missing. Or give ${o.name} a surrogate key.`, fixes));
  }
}

const isLink = (ref: string): boolean => parseRef(ref).id.startsWith('lnk_');

/** True when a stored table holds content generated from registry links, which only a registry can regenerate. */
export function hasLinkContent(doc: ModelDoc): boolean {
  return doc.physical.some((t) => t.realizes.some(isLink) || (t.foreignKeys ?? []).some((f) => isLink(f.realizes)));
}

/**
 * The validate/check rule: engine diagnostics plus drift between the stored physical section and a fresh run
 * (PHYSICAL_DRIFT per table or column; an engineVersion-only difference is one PHYSICAL_ENGINE_VERSION warning, D55).
 * Skipped while structural rules fail. `kind` is the model kind (passed in to avoid an import cycle).
 */
export function checkPhysical(doc: ModelDoc, ctx: OpContext, kind: DocumentKind<ModelDoc, never>): Diagnostic[] {
  if (modelRules.some((r) => r.check(doc, ctx).some((d) => d.severity === 'error'))) return [];
  const fresh = physicalize(doc, ctx.registry);
  if (!ctx.registry && hasLinkContent(doc)) return [...fresh.diagnostics, unchecked()];
  const blocking = fresh.diagnostics.find((d) => d.severity === 'error');
  return [...fresh.diagnostics, ...drift(doc, fresh.physical, kind, blocking)];
}

export function unchecked(): Diagnostic {
  return diag('REF_CROSS_UNCHECKED', '/physical', null, 'The physical section has tables from registry links; without a registry it cannot be checked or regenerated.', 'Run with --registry so the link tables can be checked and regenerated.');
}

export const blockedHint = (blocking: Diagnostic): string => `Fix ${blocking.code} at ${blocking.path} first: stc physicalize refuses while it stands.`;

/**
 * While `blocking` (an engine error) stands, physicalize refuses, so the drift diagnostics point at it instead of
 * offering a physicalize fix that would do nothing (#117).
 */
function drift(doc: ModelDoc, fresh: PhysicalObject[], kind: DocumentKind<ModelDoc, never>, blocking?: Diagnostic): Diagnostic[] {
  const remedy = (hint: string): [string, Fix[]] =>
    blocking ? [blockedHint(blocking), []] : [hint, [PHYSICALIZE]];
  const at = new Map<string, string>();
  doc.physical.forEach((t, i) => {
    at.set(t.id, `/physical/${i}`);
    t.columns.forEach((c, j) => at.set(c.id, `/physical/${i}/columns/${j}`));
  });
  const out: Diagnostic[] = [];
  const stale: string[] = [];
  for (const c of diff(doc, { ...doc, physical: fresh }, kind)) {
    if (c.section !== 'physical') continue;
    const fields = (c.fields ?? []).filter((f) => f.path !== '/generatedBy/engineVersion');
    if (fields.length < (c.fields ?? []).length) stale.push(c.id);
    if (c.kind === 'changed' && !fields.length) continue;
    const base = at.get(c.id) ?? (c.parentId !== undefined ? `${at.get(c.parentId) ?? '/physical'}/columns` : '/physical');
    const path = c.kind === 'changed' || c.kind === 'reordered' ? base + (fields[0]?.path ?? '') : base;
    const what = c.kind === 'added' ? 'is missing from the stored physical section' : c.kind === 'removed' ? 'is not generated by the engine' : `is ${c.kind} (${fields.map((f) => f.path).join(', ')})`;
    out.push(diag('PHYSICAL_DRIFT', path, c.id, `${c.id} ${what}.`, ...remedy('Run stc physicalize; physical is generated, so hand edits are overwritten.')));
  }
  if (stale[0] !== undefined) {
    out.push(
      diag(
        'PHYSICAL_ENGINE_VERSION',
        `${at.get(stale[0]) ?? '/physical'}/generatedBy/engineVersion`,
        stale[0],
        `${stale.length} table(s) were generated by another engine version (now ${ENGINE_VERSION}).`,
        ...remedy('Run stc physicalize to refresh generatedBy.'),
      ),
    );
  }
  return out;
}
