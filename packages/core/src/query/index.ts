// @stc/core/query: read-only helpers for the editor and canvas (ARCHITECTURE §1: the canvas imports core
// only through this entry plus types). Nothing here mutates a document or pulls in the schema validators.
import type { ModelDoc, PhysicalColumn, PhysicalObject, RegistryDoc, RelationshipPhysicalizationParams } from '@stc/schema';
import { parseRef, qualifyRef } from '../ids/refs.js';
import type { RegistryView } from '../registry/view.js';
import { toPointer } from '../validate/codes.js';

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
      const fk = t.foreignKeys?.find((f) => f.columns.includes(c.id));
      if (fk) {
        return { ...base, sources: locate(doc, fk.realizes, registry?.doc), params: fkParams(doc, fk.realizes, c.name, registry?.doc) };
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
