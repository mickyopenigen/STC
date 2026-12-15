// Pure projection of a model onto what the canvas draws for one layer. No React, no DOM, no model logic
// beyond reading: the canvas never derives or changes model state.
import type { Attribute, Cardinality, ModelDoc, PhysicalObject, RegistryDoc } from '@stc/schema';

export type ViewLayer = 'conceptual' | 'logical' | 'physical';
export const VIEW_LAYERS: readonly ViewLayer[] = ['conceptual', 'logical', 'physical'];

export const GRID = 20;
const COL_WIDTH = 320;
const COLUMNS = 4;
const HEADER_H = 40;
const ROW_H = 22;
const GAP = 60;

export type End = 'one' | 'many';

export interface AttrRow {
  id: string;
  name: string;
  type: string;
  key?: 'primary' | 'alternate';
  /** Name of the referenced VVL, or the raw ref when it is not local. */
  vvl?: string;
  nullable: boolean;
}

export interface ColRow {
  id: string;
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
}

export interface ObjectNodeData {
  kind: 'object';
  id: string;
  name: string;
  /** Null on the conceptual layer, which hides attributes. */
  attributes: AttrRow[] | null;
  [key: string]: unknown;
}

export interface TableNodeData {
  kind: 'table';
  id: string;
  name: string;
  pattern: string;
  columns: ColRow[];
  [key: string]: unknown;
}

export interface ViewNode {
  id: string;
  type: 'object' | 'table';
  position: { x: number; y: number };
  data: ObjectNodeData | TableNodeData;
}

export interface EdgeData {
  label: string;
  fromEnd: End;
  toEnd: End;
  [key: string]: unknown;
}

export interface ViewEdge {
  id: string;
  source: string;
  target: string;
  type: 'crowsfoot';
  data: EdgeData;
}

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

export function typeLabel(a: Pick<Attribute, 'logicalType' | 'length' | 'precision' | 'scale'>): string {
  if (a.logicalType === 'string' && a.length !== undefined) return `string(${a.length})`;
  if (a.logicalType === 'decimal' && a.precision !== undefined) return `decimal(${a.precision}${a.scale !== undefined ? `,${a.scale}` : ''})`;
  return a.logicalType;
}

const snap = (n: number): number => Math.round(n / GRID) * GRID;

/** Places nodes without a diagram position in a fixed grid below the positioned ones (deterministic). */
function placer(positioned: { y: number; h: number }[]): (h: number) => { x: number; y: number } {
  const top = positioned.length ? snap(Math.max(...positioned.map((p) => p.y + p.h)) + GAP) : 0;
  const colY = Array.from({ length: COLUMNS }, () => top);
  let i = 0;
  return (h) => {
    const col = i++ % COLUMNS;
    const pos = { x: col * COL_WIDTH, y: colY[col]! };
    colY[col] = snap(colY[col]! + h + GAP);
    return pos;
  };
}

/** Diagram positions by object ref, from the named diagram or the model's first one. */
function diagramPositions(doc: ModelDoc, diagramId?: string): Map<string, { x: number; y: number }> {
  const d = doc.diagrams.find((g) => g.id === diagramId) ?? doc.diagrams[0];
  return new Map((d?.nodes ?? []).map((n) => [n.ref, { x: n.x, y: n.y }]));
}

export function buildGraph(doc: ModelDoc, layer: ViewLayer, opts: { diagramId?: string; registry?: RegistryDoc } = {}): ViewGraph {
  const positions = diagramPositions(doc, opts.diagramId);
  return layer === 'physical' ? physicalGraph(doc, positions, opts.registry) : logicalGraph(doc, layer, positions);
}

function logicalGraph(doc: ModelDoc, layer: 'conceptual' | 'logical', positions: Map<string, { x: number; y: number }>): ViewGraph {
  const vvlNames = new Map(doc.vvls.map((v) => [v.id, v.name]));
  const objects = doc.objects.filter((o) => (o.layers as string[]).includes(layer));
  const height = (rows: number): number => HEADER_H + rows * ROW_H;
  const place = placer(objects.flatMap((o) => (positions.has(o.id) ? [{ y: positions.get(o.id)!.y, h: height(o.attributes.length) }] : [])));

  const nodes: ViewNode[] = objects.map((o) => {
    const attributes =
      layer === 'conceptual'
        ? null
        : o.attributes.map((a) => ({
            id: a.id,
            name: a.name,
            type: typeLabel(a),
            nullable: a.nullable ?? true,
            ...(a.keyRole ? { key: a.keyRole } : {}),
            ...(a.vvlRef !== undefined ? { vvl: vvlNames.get(a.vvlRef) ?? a.vvlRef } : {}),
          }));
    const position = positions.get(o.id) ?? place(height(attributes?.length ?? 0));
    return { id: o.id, type: 'object', position, data: { kind: 'object', id: o.id, name: o.name, attributes } };
  });

  const shown = new Set(nodes.map((n) => n.id));
  const edges: ViewEdge[] = doc.relationships
    .filter((r) => shown.has(r.from) && shown.has(r.to))
    .map((r) => ({ id: r.id, source: r.from, target: r.to, type: 'crowsfoot', data: { label: r.name, ...ends(r.cardinality) } }));
  return { nodes, edges };
}

function physicalGraph(doc: ModelDoc, positions: Map<string, { x: number; y: number }>, registry: RegistryDoc | undefined): ViewGraph {
  const height = (t: PhysicalObject): number => HEADER_H + t.columns.length * ROW_H;
  // A table sits where the object it realizes sits on the diagram; bridges and the rest are placed after.
  const anchor = (t: PhysicalObject): { x: number; y: number } | undefined => positions.get(t.realizes[0]);
  const place = placer(doc.physical.flatMap((t) => (anchor(t) ? [{ y: anchor(t)!.y, h: height(t) }] : [])));

  const nodes: ViewNode[] = doc.physical.map((t) => {
    const pk = new Set(t.primaryKey ?? []);
    const fk = new Set((t.foreignKeys ?? []).flatMap((f) => f.columns));
    const columns = t.columns.map((c) => ({ id: c.id, name: c.name, type: c.physicalType, pk: pk.has(c.id), fk: fk.has(c.id), nullable: c.nullable }));
    return {
      id: t.id,
      type: 'table',
      position: anchor(t) ?? place(height(t)),
      data: { kind: 'table', id: t.id, name: t.name, pattern: t.generatedBy.pattern, columns },
    };
  });

  const shown = new Set(nodes.map((n) => n.id));
  const cardinalityOf = (ref: string): Cardinality | undefined =>
    doc.relationships.find((r) => r.id === ref)?.cardinality ?? registry?.links.find((l) => l.id === ref.slice(ref.indexOf(':') + 1))?.cardinality;
  const edges: ViewEdge[] = doc.physical.flatMap((t) =>
    (t.foreignKeys ?? [])
      .filter((f) => shown.has(f.references.table))
      .map((f, i) => ({
        id: `${t.id}#fk${i}`,
        source: t.id,
        target: f.references.table,
        type: 'crowsfoot' as const,
        // The FK side is "many" unless the realized relationship is 1:1.
        data: { label: f.realizes, fromEnd: cardinalityOf(f.realizes) === '1:1' ? ('one' as const) : ('many' as const), toEnd: 'one' as const },
      })),
  );
  return { nodes, edges };
}
