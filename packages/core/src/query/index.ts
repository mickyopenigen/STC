// @stc/core/query: read-only helpers for the editor and canvas (ARCHITECTURE §1: the canvas imports core
// only through this entry plus types). Nothing here mutates a document or pulls in the schema validators.
import type { Diagram, ModelDoc, PhysicalColumn, PhysicalObject, RegistryDoc, RelationshipPhysicalizationParams } from '@stc/schema';
import { parseRef, qualifyRef } from '../ids/refs.js';
import { physicalize } from '../physicalize/engine.js';
import { pinMatches } from '../physicalize/patterns/bridge.js';
import type { RegistryView } from '../registry/view.js';
import { toPointer } from '../validate/codes.js';

/** The root of an object's kind tree (D70), for UIs that name who decides how kinds are stored. */
export { patternOf, rootOf } from '../physicalize/patterns/subtype.js';

/** Pinned physical names and the generated ones they replace, for the canvas rename prompt (#212). */
export { physicalName, tableName } from '../physicalize/naming.js';
export { namePins, unpinOps, type NamePin } from '../physicalize/pins.js';

/** The identifying gesture (D75): the FK of a relationship as part of the child's key. */
export { previewRename, renameEffect, type PhysicalRename } from '../workflows/renames.js';
export { identifyingBlocked, keepIdentifying, setIdentifying } from '../workflows/identifying.js';

/** What making an object a kind of another does to how the tree is stored (D78). */
export { kindEffect, type KindEffect } from '../workflows/kinds.js';

/** Diagnostics as problems: each cause with what follows from it (#313). */
export { problemsOf, type Problem } from '../workflows/causes.js';

/** The id core assigns from a name: lets one op batch add an element and refer to it (e.g. addRelationship + fkOf). */
export { uniqueId } from '../ids/slug.js';

/** A place in a model or the registry to jump to ("Go to source"). `path` is a JSON pointer into that file. */
export type SourceLocation = { file: 'model'; modelId: string; id: string; path: string } | { file: 'registry'; id: string; path: string };

// ── VVL usage ──────────────────────────────────────────────────────────────

export interface VvlUse {
  /** The model holding the attribute. */
  modelId: string;
  objectId: string;
  attributeId: string;
  /** Pointer to the attribute's vvlRef in that model. */
  path: string;
}

/**
 * Every attribute that uses each VVL, keyed by the qualified VVL ref `<ownerModelId>:<vvlId>`.
 * Covers `doc` itself (which may be newer than the registry's copy) and, given a registry, every other
 * registered model. Keys are sorted; uses are in model-id order, then document order.
 * A VVL nobody uses has no key; look it up with `vvlKey`.
 */
export function vvlUsage(doc: ModelDoc, registry?: RegistryView): ReadonlyMap<string, readonly VvlUse[]> {
  const models = new Map<string, ModelDoc>([[doc.model.id, doc]]);
  for (const id of registry?.modelIds() ?? []) {
    const m = registry!.model(id);
    if (m && !models.has(id)) models.set(id, m);
  }
  const byKey = new Map<string, VvlUse[]>();
  for (const modelId of [...models.keys()].sort()) {
    const m = models.get(modelId)!;
    m.objects.forEach((o, oi) =>
      o.attributes.forEach((a, ai) => {
        if (a.vvlRef === undefined) return;
        const key = vvlKey(modelId, a.vvlRef);
        const use = { modelId, objectId: o.id, attributeId: a.id, path: toPointer(['objects', String(oi), 'attributes', String(ai), 'vvlRef']) };
        byKey.set(key, [...(byKey.get(key) ?? []), use]);
      }),
    );
  }
  return new Map([...byKey].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The vvlUsage key for a VVL ref as written in model `from` (local 'vvl_x' or qualified 'm:vvl_x'). */
export function vvlKey(from: string, ref: string): string {
  const r = parseRef(ref);
  return qualifyRef(r.modelId ?? from, r.id);
}

/** One place another registered model needs a VVL: an attribute, or (no names) an import no attribute there uses. */
export interface VvlUseElsewhere {
  /** The VVL's id in the model that defines it. */
  vvlId: string;
  modelId: string;
  modelName: string;
  objectName?: string;
  attributeName?: string;
  /** Pointer to the vvlRef, or to the import entry, in the other model. */
  path: string;
}

/** Where other registered models use `doc`'s VVLs, in registry order. Deleting such a VVL would break those models (#235). */
export function vvlUsesElsewhere(doc: ModelDoc, registry: RegistryView): VvlUseElsewhere[] {
  const own = `${doc.model.id}:`;
  return registry.modelIds().flatMap((modelId) => {
    const m = modelId === doc.model.id ? undefined : registry.model(modelId);
    if (!m) return [];
    const at = { modelId, modelName: m.model.name };
    const uses = m.objects.flatMap((o, oi) =>
      o.attributes.flatMap((a, ai): VvlUseElsewhere[] =>
        a.vvlRef?.startsWith(own)
          ? [{ vvlId: a.vvlRef.slice(own.length), ...at, objectName: o.name, attributeName: a.name, path: toPointer(['objects', String(oi), 'attributes', String(ai), 'vvlRef']) }]
          : [],
      ),
    );
    const used = new Set(uses.map((u) => u.vvlId));
    const unused = m.imports.flatMap((imp, i) =>
      imp.model === doc.model.id
        ? imp.vvls.flatMap((vvlId, vi) => (used.has(vvlId) ? [] : [{ vvlId, ...at, path: toPointer(['imports', String(i), 'vvls', String(vi)]) }]))
        : [],
    );
    return [...uses, ...unused];
  });
}

// ── "Driven by" for physical elements ──────────────────────────────────────

export interface DrivenBy {
  /** The physical table or column asked about. */
  element: { id: string; path: string };
  /** The pattern that generated the table (generatedBy.pattern). */
  pattern: string;
  /** For a column with a generated role (surrogateKey, foreignKey, validFrom, ...). */
  role?: PhysicalColumn['role'];
  /** The logical elements this realizes: objects, attributes, relationships or registry links. */
  sources: SourceLocation[];
  /** The parameters that shaped it: physicalization settings, column overrides, FK and name pins. */
  params: SourceLocation[];
}

/**
 * What drives a physical table (`tbl_`) or column (`col_`) in `doc`, for read-only tooltips and
 * "Go to source" (D23). Registry links are located only when `registry` is given. Undefined when
 * `physicalId` is not in `doc.physical`.
 */
export function drivenBy(doc: ModelDoc, physicalId: string, registry?: Pick<RegistryView, 'doc'>): DrivenBy | undefined {
  for (const [ti, t] of doc.physical.entries()) {
    const tablePath = toPointer(['physical', String(ti)]);
    if (t.id === physicalId) {
      const sources = t.realizes.flatMap((r) => locate(doc, r, registry?.doc));
      const params = t.realizes.flatMap((r) => physicalizationOf(doc, r, registry?.doc));
      return { element: { id: t.id, path: tablePath }, pattern: t.generatedBy.pattern, sources, params };
    }
    const ci = t.columns.findIndex((c) => c.id === physicalId);
    if (ci < 0) continue;
    const c = t.columns[ci]!;
    const element = { id: c.id, path: toPointer(['physical', String(ti), 'columns', String(ci)]) };
    const base = { element, pattern: t.generatedBy.pattern, ...(c.role ? { role: c.role } : {}) };
    if (c.realizes !== undefined) return { ...base, sources: locate(doc, c.realizes, registry?.doc), params: columnParams(doc, t, c) };
    if (c.role === 'foreignKey') {
      const fks = t.foreignKeys?.filter((f) => f.columns.includes(c.id)) ?? []; // several when links share the column (D75)
      if (fks.length) {
        return { ...base, sources: fks.flatMap((f) => locate(doc, f.realizes, registry?.doc)), params: fks.flatMap((f) => fkParams(doc, f.realizes, c.name, registry?.doc)) };
      }
    }
    // Surrogate key, SCD2 and audit columns come from the table's pattern.
    return { ...base, sources: t.realizes.flatMap((r) => locate(doc, r, registry?.doc)), params: t.realizes.flatMap((r) => physicalizationOf(doc, r, registry?.doc)) };
  }
  return undefined;
}

/** Where a logical ref lives: a local object, attribute or relationship, or a registry link. */
function locate(doc: ModelDoc, ref: string, reg: RegistryDoc | undefined): SourceLocation[] {
  const { modelId, id } = parseRef(ref);
  if (id.startsWith('lnk_')) {
    const li = reg?.links.findIndex((l) => l.id === id) ?? -1;
    return li < 0 ? [] : [{ file: 'registry', id, path: toPointer(['links', String(li)]) }];
  }
  if (modelId !== null && modelId !== doc.model.id) return [];
  const at = (path: string[]): SourceLocation[] => [{ file: 'model', modelId: doc.model.id, id, path: toPointer(path) }];
  if (id.startsWith('obj_')) {
    const oi = doc.objects.findIndex((o) => o.id === id);
    return oi < 0 ? [] : at(['objects', String(oi)]);
  }
  if (id.startsWith('rel_')) {
    const ri = doc.relationships.findIndex((r) => r.id === id);
    return ri < 0 ? [] : at(['relationships', String(ri)]);
  }
  if (id.startsWith('att_')) {
    for (const [oi, o] of doc.objects.entries()) {
      const ai = o.attributes.findIndex((a) => a.id === id);
      if (ai >= 0) return at(['objects', String(oi), 'attributes', String(ai)]);
    }
  }
  return [];
}

/** The `physicalization` setting of a realized object, relationship or link, when it has one. */
function physicalizationOf(doc: ModelDoc, ref: string, reg: RegistryDoc | undefined): SourceLocation[] {
  return locate(doc, ref, reg).flatMap((loc) => {
    const node = loc.file === 'registry' ? reg?.links.find((l) => l.id === loc.id) : (doc.objects.find((o) => o.id === loc.id) ?? doc.relationships.find((r) => r.id === loc.id));
    return node?.physicalization ? [{ ...loc, path: `${loc.path}/physicalization` }] : [];
  });
}

/** A realized attribute's column override, and the table-level partitionBy/clusterBy entries naming it. */
function columnParams(doc: ModelDoc, t: PhysicalObject, c: PhysicalColumn): SourceLocation[] {
  const attr = parseRef(c.realizes!).id;
  const out: SourceLocation[] = [];
  for (const ref of t.realizes) {
    const oi = doc.objects.findIndex((o) => o.id === parseRef(ref).id);
    const params = oi < 0 ? undefined : doc.objects[oi]!.physicalization?.params;
    if (!params) continue;
    const at = (...segs: string[]): SourceLocation => ({
      file: 'model',
      modelId: doc.model.id,
      id: doc.objects[oi]!.id,
      path: toPointer(['objects', String(oi), 'physicalization', 'params', ...segs]),
    });
    params.columns?.forEach((o, i) => o.attr === attr && out.push(at('columns', String(i))));
    params.partitionBy?.forEach((a, i) => a === attr && out.push(at('partitionBy', String(i))));
    params.clusterBy?.forEach((a, i) => a === attr && out.push(at('clusterBy', String(i))));
  }
  return out;
}

/** The FK's relationship/link physicalization, narrowed to the fkColumns pin naming this column if any. */
function fkParams(doc: ModelDoc, ref: string, columnName: string, reg: RegistryDoc | undefined): SourceLocation[] {
  return physicalizationOf(doc, ref, reg).map((loc) => {
    const id = loc.id;
    const node = loc.file === 'registry' ? reg?.links.find((l) => l.id === id) : doc.relationships.find((r) => r.id === id);
    const pins: RelationshipPhysicalizationParams['fkColumns'] = node?.physicalization?.params?.fkColumns;
    const pi = pins?.findIndex((p) => p.name === columnName) ?? -1;
    return pi < 0 ? loc : { ...loc, path: `${loc.path}/params/fkColumns/${pi}` };
  });
}

// ── FK mapping of a relationship ───────────────────────────────────────────

/** One FK column and the key column it references. */
export interface FkPair {
  /** The FK column, on the table that holds the FK. */
  column: string;
  type: string;
  nullable: boolean;
  /** The referenced column, on `FkEnd.table`. */
  references: { column: string; type: string };
  /** What is referenced: one of the end object's primary-key attributes (its business key, D67), or its surrogate key. */
  key: { kind: 'businessKey'; attr: string } | { kind: 'surrogateKey' };
  /**
   * Where the FK column's name comes from: the referenced column, a pin in the relationship's physicalization, an
   * attribute declaring fkOf (D43), or the relationship itself when the plain name would clash or the object is linked to itself or its own kind (role, D75). `shared`:
   * the FKs of `with` (relationship IDs, or a kind's object ID) use the same column.
   */
  name: { kind: 'derived' } | { kind: 'pinned' } | { kind: 'fkOf'; attr: string } | { kind: 'shared'; with: string[] } | { kind: 'role' };
}

/** The FK to one end of a relationship. */
export interface FkEnd {
  end: 'from' | 'to';
  /** The referenced object, and the name of its table. */
  object: string;
  table: string;
  pairs: FkPair[];
}

export interface FkMapping {
  /** Name of the table that holds the FK columns: the `to` object's table, or the bridge table. */
  table: string;
  /** True for a bridge table (M:N by default), which holds an FK to each end. */
  bridge: boolean;
  /** The FK to the `from` end; a bridge also has one to the `to` end. */
  ends: FkEnd[];
  /**
   * Whether the FK is part of the child's key, an identifying link (D75): derived, never stored. `partly` also covers a
   * key that holds the surrogate key of a parent with history, which names one version and not the parent.
   */
  identifying: 'yes' | 'partly' | 'no';
  /** The child's primary-key attributes that hold this FK. */
  keyAttributes: string[];
}

/**
 * The FK each local relationship produces, keyed by relationship id, from a fresh physicalize run: right even when
 * the stored physical section is stale, and no rule is repeated here. A relationship that yields no FK (an end
 * without a key, or a conceptual-only end) has no entry; the engine's diagnostics say why. `tables`: that run, when the
 * caller has it already.
 */
export function fkMappings(doc: ModelDoc, tables: readonly PhysicalObject[] = physicalize(doc).physical): ReadonlyMap<string, FkMapping> {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const out = new Map<string, FkMapping>();
  for (const r of doc.relationships) {
    const holders = tables.filter((t) => t.foreignKeys?.some((f) => f.realizes === r.id));
    // A bridge realizes the relationship itself; otherwise the `to` table is the only holder.
    const t = holders.find((x) => x.realizes.includes(r.id)) ?? holders[0];
    if (!t) continue;
    const declared = doc.objects.find((o) => o.id === r.to)?.attributes.filter((a) => a.fkOf?.relationship === r.id) ?? [];
    const pins = r.physicalization?.params?.fkColumns ?? [];
    const ends = (t.foreignKeys ?? [])
      .filter((f) => f.realizes === r.id)
      .flatMap((f, i): FkEnd[] => {
        const end = i === 0 ? 'from' : 'to';
        const ref = byId.get(f.references.table);
        if (!ref) return [];
        const pairs = f.columns.map((id, k): FkPair => {
          const col = t.columns.find((c) => c.id === id)!;
          const refCol = ref.columns.find((c) => c.id === f.references.columns[k])!;
          const attr = keyAttr(byId, ref, refCol);
          // Matched as the engine does: fkOf.attr names the key, or is omitted for a single-column key.
          const fkOf = end === 'from' ? declared.find((a) => (a.fkOf!.attr !== undefined ? a.fkOf!.attr === attr : f.columns.length === 1)) : undefined;
          const pinned = pins.some((p) => pinMatches(p, { end, modelId: doc.model.id }, attr));
          const shared = t.foreignKeys!.filter((x) => x !== f && x.columns.includes(id)).map((x) => x.realizes);
          return {
            column: col.name,
            type: col.physicalType,
            nullable: col.nullable,
            references: { column: refCol.name, type: refCol.physicalType },
            key: attr !== undefined ? { kind: 'businessKey', attr } : { kind: 'surrogateKey' },
            name: fkOf
              ? { kind: 'fkOf', attr: fkOf.id }
              : shared.length
                ? { kind: 'shared', with: shared }
                : pinned
                  ? { kind: 'pinned' }
                  : { kind: col.name === refCol.name ? 'derived' : 'role' },
          };
        });
        return [{ end, object: end === 'from' ? r.from : r.to, table: ref.name, pairs }];
      });
    const bridge = t.realizes.includes(r.id);
    const f = t.foreignKeys!.find((x) => x.realizes === r.id)!;
    const child = doc.objects.find((o) => o.id === r.to)?.attributes ?? [];
    const inKey = bridge ? [] : f.columns.flatMap((id) => child.filter((a) => a.keyRole === 'primary' && a.id === t.columns.find((c) => c.id === id)?.realizes));
    const ref = byId.get(f.references.table);
    const perVersion = !!ref?.columns.some((c) => c.role === 'validFrom') && ref.columns.some((c) => c.role === 'surrogateKey' && f.references.columns.includes(c.id));
    out.set(r.id, {
      table: t.name,
      bridge,
      ends,
      identifying: !inKey.length && (bridge || !declared.some((a) => a.keyRole === 'primary')) ? 'no' : inKey.length === f.columns.length && !perVersion ? 'yes' : 'partly',
      keyAttributes: inKey.map((a) => a.id),
    });
  }
  return out;
}

/** The key attribute a referenced column carries. A subtype.split table is keyed by its FK to the supertype, so follow that. */
function keyAttr(byId: ReadonlyMap<string, PhysicalObject>, t: PhysicalObject, c: PhysicalColumn): string | undefined {
  for (let hops = 0; hops < byId.size && !c.realizes && c.role === 'foreignKey'; hops++) {
    const f = t.foreignKeys?.find((x) => x.columns.includes(c.id));
    const next = f && byId.get(f.references.table);
    const col = next?.columns.find((x) => x.id === f!.references.columns[f!.columns.indexOf(c.id)]);
    if (!next || !col) break;
    [t, c] = [next, col];
  }
  return c.realizes;
}

// ── Diagram membership by tags (D66) ───────────────────────────────────────

/** What a diagram shows, by ID. */
export interface DiagramView {
  /** Local objects carrying any of the diagram's tags; every object when it has no tag filter. */
  objects: ReadonlySet<string>;
  /** Tables realizing a shown object, and bridge (relationship or registry link) tables whose local referenced tables are all shown. */
  tables: ReadonlySet<string>;
  /** Relationships with both ends shown. */
  relationships: ReadonlySet<string>;
  /** Relationships with exactly one end shown, in document order, for the canvas to draw as a stub towards `other`. */
  stubs: readonly { relationship: string; shown: string; other: string }[];
}

/** Which objects, tables and relationships `diagram` shows (D66). No diagram, or no or an empty tag filter, is the "all" view. */
export function diagramView(doc: ModelDoc, diagram?: Pick<Diagram, 'tags'>): DiagramView {
  const filter = diagram?.tags?.length ? new Set(diagram.tags) : undefined;
  const objects = new Set(doc.objects.filter((o) => !filter || o.tags?.some((t) => filter.has(t))).map((o) => o.id));
  const relationships = new Set<string>();
  const stubs: { relationship: string; shown: string; other: string }[] = [];
  for (const r of doc.relationships) {
    const [f, t] = [objects.has(r.from), objects.has(r.to)];
    if (f && t) relationships.add(r.id);
    else if (f || t) stubs.push({ relationship: r.id, shown: f ? r.from : r.to, other: f ? r.to : r.from });
  }
  const ofObject = (t: PhysicalObject): boolean => t.realizes.some((r) => r.startsWith('obj_'));
  const tables = new Set(doc.physical.filter((t) => ofObject(t) && t.realizes.some((r) => objects.has(r))).map((t) => t.id));
  // Bridges: a registry link's foreign end (`<modelId>:tbl_`) belongs to another model, so only local ends decide.
  const bridges = doc.physical.filter((t) => {
    if (ofObject(t)) return false;
    const ends = (t.foreignKeys ?? []).map((f) => f.references.table).filter((x) => !x.includes(':'));
    return ends.length ? ends.every((x) => tables.has(x)) : !filter;
  });
  for (const t of bridges) tables.add(t.id);
  return { objects, tables, relationships, stubs };
}
