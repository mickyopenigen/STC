// Pure projection of a model onto what the canvas draws for one layer. No React, no DOM, no model logic
// beyond reading: the canvas never derives or changes model state.
import type { Attribute, Cardinality, ModelDoc, ModelObject, PhysicalObject, RegistryDoc, Relationship, Vvl } from '@stc/schema';
import { diagramView, fkMappings, type DiagramView } from '@stc/core/query';
import type { GhostObject, ImportedVvl } from '../protocol.js';
import { KEY_KINDS } from './fields.js';
import { edgeTitle, pairText, pkText } from './keys.js';
import type { Route } from './route.js';
import { relationshipSentence } from './sentence.js';

export type ViewLayer = 'conceptual' | 'logical' | 'physical';
export const VIEW_LAYERS: readonly ViewLayer[] = ['conceptual', 'logical', 'physical'];

export const GRID = 20;
/** Room beside a box for the label of a link to the next one. */
export const LINK_GAP = 200;
const COLUMNS = 4;
const HEADER_H = 40;
const ROW_H = 22;
export const GAP = 60;

export type End = 'one' | 'many';
/** Inner crow's-foot symbol: circle (optional) or bar (mandatory); absent when unspecified (D58). */
export type Mark = 'optional' | 'mandatory';

export interface AttrRow {
  id: string;
  name: string;
  type: string;
  key?: 'primary' | 'alternate';
  /** The attribute is declared as a relationship's foreign key (fkOf). */
  fk?: true;
  /** Name of the referenced VVL, or the raw ref when it is neither local nor resolved by the host. */
  vvl?: string;
  /** The attribute's vvlRef as written, to open the VVL panel at it. */
  vvlRef?: string;
  /** The VVL's codes, when it is known. */
  vvlCodes?: string[];
  nullable: boolean;
}

export interface ColRow {
  id: string;
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
  /** The local attribute the column realizes, for connect gestures. */
  attr?: string;
  /** PK tag tooltip: what the key is and what references it. */
  pkTitle?: string;
  /** FK tag: the referenced table's id, `account.account_sk`, and a tooltip naming the relationship and every column pair. */
  fkTo?: { table: string; text: string; title: string };
}

export interface ObjectNodeData {
  kind: 'object';
  id: string;
  name: string;
  /** Null on the conceptual layer, which hides attributes. */
  attributes: AttrRow[] | null;
  /** The attribute selected in the properties panel, if it is on this object (view state, set by the canvas). */
  selectedAttr?: string;
  /** The row for a new attribute is open (view state, set by the canvas). */
  adding?: boolean;
  /** Relationships to objects this diagram's tag filter leaves out, drawn as short stubs; absent when none. */
  stubs?: Stub[];
  [key: string]: unknown;
}

/** A relationship whose other end is off the diagram: its id, the other object's id and name. */
export interface Stub {
  relationship: string;
  other: string;
  name: string;
}

/** An imported object placed on this model's diagram: read-only, rendered distinctly. */
export interface GhostNodeData {
  kind: 'ghost';
  /** Qualified ref `<modelId>:<objectId>`; also the node id and the diagram node ref. */
  id: string;
  modelId: string;
  objectId: string;
  /** The object's name when the host resolved it, else its id. */
  name: string;
  attributes: AttrRow[] | null;
  /** Pointer into the source model, when known. */
  path: string;
  [key: string]: unknown;
}

export interface TableNodeData {
  kind: 'table';
  id: string;
  name: string;
  pattern: string;
  columns: ColRow[];
  /** The local object the table realizes; undefined for relationship and registry-link tables (not connectable). */
  object?: string;
  /** Stubs of the object the table realizes, as on the logical layer. */
  stubs?: Stub[];
  [key: string]: unknown;
}

export interface ViewNode {
  id: string;
  type: 'object' | 'ghost' | 'table';
  position: { x: number; y: number };
  data: ObjectNodeData | GhostNodeData | TableNodeData;
}

export interface EdgeData {
  label: string;
  fromEnd: End;
  toEnd: End;
  fromMark?: Mark;
  toMark?: Mark;
  /** Tooltip: the relationship in a sentence, then which end holds the FK via which columns (logical layer). */
  title?: string;
  /** Where the canvas draws it (view/route.ts). */
  route?: Route;
  /** Faded by focus mode (view state, set by the canvas). */
  dim?: boolean;
  [key: string]: unknown;
}

/** A relationship (crow's foot), or a supertype -> subtype generalisation, which is not a relationship (#147). */
export type ViewEdge = { id: string; source: string; target: string } & (
  | { type: 'crowsfoot'; data: EdgeData }
  | { type: 'generalisation'; data: { label: string; [key: string]: unknown } }
);

export interface ViewGraph {
  nodes: ViewNode[];
  edges: ViewEdge[];
}

/** Crow's-foot ends for a cardinality read from → to. */
export function ends(c: Cardinality): { fromEnd: End; toEnd: End } {
  if (c === '1:1') return { fromEnd: 'one', toEnd: 'one' };
  if (c === '1:N') return { fromEnd: 'one', toEnd: 'many' };
  return { fromEnd: 'many', toEnd: 'many' };
}

const mark = (optional: boolean | undefined): Mark | undefined => (optional === undefined ? undefined : optional ? 'optional' : 'mandatory');

/** Optionality marks per D58: fromOptional is drawn on the `to` end, toOptional on the `from` end. */
export function marks(r: Pick<Relationship, 'fromOptional' | 'toOptional'>): { fromMark?: Mark; toMark?: Mark } {
  const fromMark = mark(r.toOptional);
  const toMark = mark(r.fromOptional);
  return { ...(fromMark ? { fromMark } : {}), ...(toMark ? { toMark } : {}) };
}

export function typeLabel(a: Pick<Attribute, 'logicalType' | 'length' | 'precision' | 'scale'>): string {
  if (a.logicalType === 'string' && a.length !== undefined) return `string(${a.length})`;
  if (a.logicalType === 'decimal' && a.precision !== undefined) return `decimal(${a.precision}${a.scale !== undefined ? `,${a.scale}` : ''})`;
  return a.logicalType;
}

export const snap = (n: number): number => Math.round(n / GRID) * GRID;
export const NODE_W = 260;
/** Links meet a box this far down its left or right side (theme.css `.stc-node > .react-flow__handle`). */
export const HANDLE_Y = 15;
/** Rendered height estimate, for placement and auto-layout. */
export const nodeHeight = (rows: number): number => HEADER_H + rows * ROW_H;
/** Rows a node draws: table columns, or attributes (none on the conceptual layer) plus a local object's + Add attribute. */
export const rowCount = (n: ViewNode): number =>
  n.data.kind === 'table' ? n.data.columns.length : n.data.attributes ? n.data.attributes.length + (n.data.kind === 'object' ? 1 : 0) : 0;
/** Rendered width estimate: a table is as wide as its longest row (theme.css .stc-row, .stc-key-tag), which an FK tag makes long. */
const tableWidth = (columns: readonly ColRow[]): number =>
  Math.max(NODE_W, ...columns.map((c) => 46 + 7 * c.name.length + 7.2 * c.type.length + (c.pk && c.fk ? 14 : 0) + (c.pk ? 30 : 0) + (c.fkTo ? 50 + 6.6 * c.fkTo.text.length : 0)));
export const nodeWidth = (n: Pick<ViewNode, 'data'>): number => (n.data.kind === 'table' ? tableWidth(n.data.columns) : NODE_W);

/**
 * Pushes each node down, in reading order, until it clears every node placed before it by a grid step, so a
 * box that grew (attributes added) never covers the one below it. View only: a later layout save keeps it.
 */
export function clearOverlaps(nodes: ViewNode[]): ViewNode[] {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const order = [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  const moved = new Map<string, { x: number; y: number }>();
  for (const n of order) {
    const { x } = n.position;
    let { y } = n.position;
    const [w, h] = [nodeWidth(n), nodeHeight(rowCount(n))];
    // shortcut: an object is taken as NODE_W wide; a wider one (long names) can still touch its right neighbour.
    for (let hit; (hit = placed.find((p) => x < p.x + p.w && p.x < x + w && y < p.y + p.h + GRID && p.y < y + h + GRID)); ) {
      y = Math.ceil((hit.y + hit.h + GRID) / GRID) * GRID;
    }
    placed.push({ x, y, w, h });
    if (y !== n.position.y) moved.set(n.id, { x, y });
  }
  return moved.size ? nodes.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id)! } : n)) : nodes;
}

/** Places nodes without a diagram position in a fixed grid below the positioned ones (deterministic); `widths` are theirs, in order, when wider than NODE_W. */
function placer(positioned: { y: number; h: number }[], widths: readonly number[] = []): (h: number) => { x: number; y: number } {
  const top = positioned.length ? snap(Math.max(...positioned.map((p) => p.y + p.h)) + GAP) : 0;
  const colY = Array.from({ length: COLUMNS }, () => top);
  const colX = [0];
  for (let c = 0; c < COLUMNS; c++) colX.push(snap(colX[c]! + Math.max(NODE_W, ...widths.filter((_, k) => k % COLUMNS === c)) + LINK_GAP));
  let i = 0;
  return (h) => {
    const col = i++ % COLUMNS;
    const pos = { x: colX[col]!, y: colY[col]! };
    colY[col] = snap(colY[col]! + h + GAP);
    return pos;
  };
}

/** Every tag the model declares (settings.tags) or uses on an object, sorted: suggestions for tag fields. */
export const modelTags = (doc: ModelDoc): string[] => [...new Set([...(doc.settings.tags ?? []), ...doc.objects.flatMap((o) => o.tags ?? [])])].sort();

/** The named diagram, or the model's first one. */
export function pickDiagram(doc: ModelDoc, diagramId?: string): ModelDoc['diagrams'][number] | undefined {
  return doc.diagrams.find((g) => g.id === diagramId) ?? doc.diagrams[0];
}

export interface GraphOptions {
  diagramId?: string;
  registry?: RegistryDoc;
  ghosts?: readonly GhostObject[];
  importedVvls?: readonly ImportedVvl[];
}

export function buildGraph(doc: ModelDoc, layer: ViewLayer, opts: GraphOptions = {}): ViewGraph {
  const diagram = pickDiagram(doc, opts.diagramId);
  const positions = new Map((diagram?.nodes ?? []).map((n) => [n.ref, { x: n.x, y: n.y }]));
  // D66: the diagram's tag filter decides which objects and tables it shows.
  const view = diagramView(doc, diagram);
  const stubs = new Map<string, Stub[]>();
  for (const s of view.stubs) {
    const other = doc.objects.find((o) => o.id === s.other);
    stubs.set(s.shown, [...(stubs.get(s.shown) ?? []), { relationship: s.relationship, other: s.other, name: other?.name ?? s.other }]);
  }
  if (layer === 'physical') return spaced(physicalGraph(doc, positions, view, stubs, opts.registry));
  // Ghosts: imported objects this diagram places. Refs qualified with this model's own id are local.
  const own = `${doc.model.id}:`;
  const ghostRefs = (diagram?.nodes ?? []).map((n) => n.ref).filter((r) => r.includes(':') && !r.startsWith(own));
  return spaced(logicalGraph(doc, layer, positions, ghostRefs, view, stubs, opts));
}

const spaced = (g: ViewGraph): ViewGraph => ({ ...g, nodes: clearOverlaps(g.nodes) });

function attrRows(o: ModelObject, vvls: ReadonlyMap<string, Vvl>): AttrRow[] {
  return o.attributes.map((a) => {
    const v = a.vvlRef === undefined ? undefined : vvls.get(a.vvlRef);
    return {
      id: a.id,
      name: a.name,
      type: typeLabel(a),
      nullable: a.nullable ?? true,
      ...(a.keyRole ? { key: a.keyRole } : {}),
      ...(a.fkOf ? { fk: true as const } : {}),
      ...(a.vvlRef !== undefined ? { vvl: v?.name ?? a.vvlRef, vvlRef: a.vvlRef } : {}),
      ...(v ? { vvlCodes: v.values.map((x) => x.code) } : {}),
    };
  });
}

function logicalGraph(
  doc: ModelDoc,
  layer: 'conceptual' | 'logical',
  positions: Map<string, { x: number; y: number }>,
  ghostRefs: string[],
  view: DiagramView,
  stubs: ReadonlyMap<string, Stub[]>,
  opts: GraphOptions,
): ViewGraph {
  const vvls = new Map<string, Vvl>([...doc.vvls.map((v) => [v.id, v] as const), ...(opts.importedVvls ?? []).map((i) => [i.ref, i.vvl] as const)]);
  const objects = doc.objects.filter((o) => (o.layers as string[]).includes(layer) && view.objects.has(o.id));
  const place = placer(objects.flatMap((o) => (positions.has(o.id) ? [{ y: positions.get(o.id)!.y, h: nodeHeight(o.attributes.length + 1) }] : [])));

  const nodes: ViewNode[] = objects.map((o) => {
    const attributes = layer === 'conceptual' ? null : attrRows(o, vvls);
    const position = positions.get(o.id) ?? place(nodeHeight(attributes ? attributes.length + 1 : 0));
    return { id: o.id, type: 'object', position, data: { kind: 'object', id: o.id, name: o.name, attributes, ...(stubs.has(o.id) ? { stubs: stubs.get(o.id)! } : {}) } };
  });
  for (const ref of ghostRefs) {
    const [modelId, objectId] = ref.split(':') as [string, string];
    const g = opts.ghosts?.find((x) => x.ref === ref);
    // VVL names of another model are not known here; badges show the raw ref.
    const attributes = layer === 'conceptual' || !g ? null : attrRows(g.object, new Map());
    const data: GhostNodeData = { kind: 'ghost', id: ref, modelId, objectId, name: g?.object.name ?? objectId, attributes, path: g?.path ?? '' };
    nodes.push({ id: ref, type: 'ghost', position: positions.get(ref)!, data });
  }

  const shown = new Map(nodes.map((n) => [n.id, n.data.name]));
  const fks = layer === 'logical' ? fkMappings(doc) : undefined;
  const edges: ViewEdge[] = doc.relationships
    .filter((r) => shown.has(r.from) && shown.has(r.to))
    .map((r) => ({
      id: r.id,
      source: r.from,
      target: r.to,
      type: 'crowsfoot',
      data: { label: r.name, ...ends(r.cardinality), ...marks(r), title: relationshipSentence(r, shown.get(r.from)!, shown.get(r.to)!) + (fks ? `\n${edgeTitle(doc, r, fks.get(r.id))}` : '') },
    }));
  // Supertype -> subtype, so auto-layout ranks the supertype first. The id cannot clash with a rel_ id.
  for (const o of objects) {
    if (o.supertype !== undefined && shown.has(o.supertype)) {
      const sup = objects.find((x) => x.id === o.supertype)!;
      edges.push({ id: `${o.id}#supertype`, source: o.supertype, target: o.id, type: 'generalisation', data: { label: `${o.name} is a kind of ${sup.name}` } });
    }
  }
  // Registry links between objects on this diagram (a local end is written qualified in the registry).
  const local = (ref: string): string => (ref.startsWith(`${doc.model.id}:`) ? ref.slice(doc.model.id.length + 1) : ref);
  for (const l of opts.registry?.links ?? []) {
    const [source, target] = [local(l.from), local(l.to)];
    if (shown.has(source) && shown.has(target) && (source !== l.from || target !== l.to)) {
      edges.push({ id: l.id, source, target, type: 'crowsfoot', data: { label: l.relationship, ...ends(l.cardinality), ...marks(l), title: relationshipSentence(l, shown.get(source)!, shown.get(target)!) } });
    }
  }
  return { nodes, edges };
}

function physicalGraph(
  doc: ModelDoc,
  positions: Map<string, { x: number; y: number }>,
  view: DiagramView,
  stubs: ReadonlyMap<string, Stub[]>,
  registry: RegistryDoc | undefined,
): ViewGraph {
  const tables = doc.physical.filter((t) => view.tables.has(t.id));
  const height = (t: PhysicalObject): number => nodeHeight(t.columns.length);
  // A table sits where the diagram places it (D65), else where the object it realizes sits; the rest are placed after.
  const anchor = (t: PhysicalObject): { x: number; y: number } | undefined => positions.get(t.id) ?? positions.get(t.realizes[0]);

  // An FK realizes a local relationship or a registry link (`<modelId>:<lnk_ id>`); edges and FK tags show its name.
  const realized = (ref: string): { cardinality: Cardinality; name: string } | undefined => {
    const r = doc.relationships.find((x) => x.id === ref);
    const l = registry?.links.find((x) => x.id === ref.slice(ref.indexOf(':') + 1));
    return r ? r : l && { cardinality: l.cardinality, name: l.relationship };
  };
  // Key tags (#145) read the stored layer: what each FK column references, and which FK columns reference each column.
  const byId = new Map(doc.physical.map((t) => [t.id, t]));
  const colName = (t: PhysicalObject | undefined, id: string): string => t?.columns.find((c) => c.id === id)?.name ?? id;
  const referencedBy = new Map<string, string[]>();
  for (const t of doc.physical) {
    for (const f of t.foreignKeys ?? []) {
      f.references.columns.forEach((rc, i) => referencedBy.set(rc, [...(referencedBy.get(rc) ?? []), `${t.name}.${colName(t, f.columns[i]!)}`]));
    }
  }

  const drawn = tables.map((t): Omit<ViewNode, 'position'> => {
    const pk = new Set(t.primaryKey ?? []);
    const fkTo = new Map<string, NonNullable<ColRow['fkTo']>>();
    for (const f of t.foreignKeys ?? []) {
      const ref = byId.get(f.references.table);
      const refName = ref?.name ?? f.references.table;
      const target = (i: number): string => `${refName}.${colName(ref, f.references.columns[i]!)}`;
      // A subtype.split subtype's FK realizes the subtype object: its key is its supertype's.
      const why = f.realizes.startsWith('obj_') ? "Its supertype's key" : `Relationship ${realized(f.realizes)?.name ?? f.realizes}`;
      const title = `${why}: ${f.columns.map((c, i) => pairText(t.name, colName(t, c), refName, colName(ref, f.references.columns[i]!))).join('; ')}`;
      // A column shared by several FKs (D75) is tagged with the first and explains them all.
      f.columns.forEach((c, i) => {
        const first = fkTo.get(c);
        fkTo.set(c, first ? { ...first, title: `${first.title}\n${title}` } : { table: f.references.table, text: target(i), title });
      });
    }
    const owner = doc.objects.find((o) => o.id === t.realizes[0]);
    const strategy = (owner?.physicalization?.params?.surrogateKey ?? doc.settings.surrogateKey)?.strategy ?? 'identity';
    const keyKind = (c: PhysicalObject['columns'][number]): string =>
      c.role === 'surrogateKey'
        ? `Surrogate key (${KEY_KINDS[strategy]})${t.generatedBy.pattern === 'scd2' ? ', one per version (scd2)' : ''}`
        : c.role === 'validFrom'
          ? 'Valid-from: part of the key, one row per version (scd2)'
          : c.role === 'foreignKey'
            ? 'Part of the key, from a foreign key'
            : c.realizes
              ? 'Business key'
              : 'Primary key';
    const columns = t.columns.map(
      (c): ColRow => ({
        id: c.id,
        name: c.name,
        type: c.physicalType,
        pk: pk.has(c.id),
        fk: fkTo.has(c.id),
        nullable: c.nullable,
        ...(c.realizes?.startsWith('att_') ? { attr: c.realizes } : {}),
        ...(pk.has(c.id) ? { pkTitle: pkText(keyKind(c), referencedBy.get(c.id) ?? []) } : {}),
        ...(fkTo.has(c.id) ? { fkTo: fkTo.get(c.id)! } : {}),
      }),
    );
    const object = t.realizes.find((r) => r.startsWith('obj_'));
    return {
      id: t.id,
      type: 'table',
      data: {
        kind: 'table',
        id: t.id,
        name: t.name,
        pattern: t.generatedBy.pattern,
        columns,
        ...(object ? { object } : {}),
        ...(object && stubs.has(object) ? { stubs: stubs.get(object)! } : {}),
      },
    };
  });
  const place = placer(
    tables.flatMap((t) => (anchor(t) ? [{ y: anchor(t)!.y, h: height(t) }] : [])),
    drawn.filter((_, i) => !anchor(tables[i]!)).map(nodeWidth),
  );
  const nodes: ViewNode[] = drawn.map((n, i) => ({ ...n, position: anchor(tables[i]!) ?? place(height(tables[i]!)) }));

  const shown = new Set(nodes.map((n) => n.id));
  const edges: ViewEdge[] = tables.flatMap((t) =>
    (t.foreignKeys ?? [])
      .filter((f) => shown.has(f.references.table))
      .map((f, i) => {
        const ref = byId.get(f.references.table)!;
        return {
          id: `${t.id}#fk${i}`,
          // Drawn from the referenced (parent) table to the FK table, as logical edges run from parent to child.
          source: f.references.table,
          target: t.id,
          type: 'crowsfoot' as const,
          data: {
            // A kind's table links to its parent kind's by the key they share, not by a relationship.
            label: realized(f.realizes)?.name ?? (f.realizes.startsWith('obj_') ? 'kind of' : `link to ${ref.name}`),
            fromEnd: 'one' as const,
            // The FK side is "many" unless the realized relationship is 1:1.
            toEnd: realized(f.realizes)?.cardinality === '1:1' ? ('one' as const) : ('many' as const),
            title: `${t.name} holds the foreign key: ${f.columns.map((c, k) => pairText(t.name, colName(t, c), ref.name, colName(ref, f.references.columns[k]!))).join('; ')}`,
          },
        };
      }),
  );
  return { nodes, edges };
}

/**
 * The logical end of a connect gesture at a node and handle: an object (header handle) or one of its
 * attributes (row handle). On the physical layer a table resolves to the object it realizes and a column to
 * the attribute it realizes (D23: gestures there compile to logical ops). Undefined for ghosts and for tables
 * that realize a relationship or registry link.
 */
export function connectEnd(graph: ViewGraph, nodeId: string, handleId?: string | null): { object: string; attr?: string } | undefined {
  const d = graph.nodes.find((n) => n.id === nodeId)?.data;
  if (d?.kind === 'object') return { object: d.id, ...(handleId ? { attr: handleId } : {}) };
  if (d?.kind !== 'table' || !d.object) return undefined;
  const attr = d.columns.find((c) => c.id === handleId)?.attr;
  return { object: d.object, ...(attr ? { attr } : {}) };
}

/** Nodes within `depth` hops of `id` (edges in either direction) and the edges among them: focus mode, view state only. */
export function neighbourhood(edges: readonly Pick<ViewEdge, 'id' | 'source' | 'target'>[], id: string, depth: number): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]);
  let frontier = nodes;
  for (let d = 0; d < depth && frontier.size; d++) {
    const next = new Set<string>();
    for (const e of edges) {
      if (frontier.has(e.source) && !nodes.has(e.target)) next.add(e.target);
      if (frontier.has(e.target) && !nodes.has(e.source)) next.add(e.source);
    }
    for (const n of next) nodes.add(n);
    frontier = next;
  }
  return { nodes, edges: new Set(edges.filter((e) => nodes.has(e.source) && nodes.has(e.target)).map((e) => e.id)) };
}
