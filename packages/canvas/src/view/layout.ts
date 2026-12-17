// Layout ops: the only model change the diagram itself proposes. Pure; the host applies (and core snaps).
import dagre from '@dagrejs/dagre';
import type { DiagramNode, ModelOp } from '@stc/schema';
import { GRID, NODE_W, nodeHeight, snap, type ViewGraph, type ViewNode } from './graph.js';

type Pos = { x: number; y: number };

const rows = (n: ViewNode): number => {
  const d = n.data;
  return d.kind === 'table' ? d.columns.length : (d.attributes?.length ?? 0);
};

/**
 * The diagram's nodes with `moved` positions applied, snapped and sorted by ref. Nodes of the diagram that
 * this view does not show (other layers) keep their place, since setLayout replaces the whole list.
 */
function merged(existing: readonly DiagramNode[], moved: ReadonlyMap<string, Pos>): DiagramNode[] {
  const all = new Map(existing.map((n) => [n.ref, { x: n.x, y: n.y }]));
  for (const [ref, p] of moved) all.set(ref, { x: snap(p.x), y: snap(p.y) });
  return [...all].map(([ref, p]) => ({ ref, ...p })).sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

/**
 * setLayout for a node dropped at `to`. Null when the snapped position equals where the node was drawn,
 * so a drag of less than one grid step changes nothing. Every shown node is persisted at its drawn place.
 */
export function moveOps(diagramId: string, existing: readonly DiagramNode[], graph: ViewGraph, id: string, to: Pos): ModelOp[] | null {
  const nodes = movedNodes(existing, graph, id, to);
  return nodes && [{ op: 'setLayout', diagramId, nodes }];
}

/** The diagram nodes after a drop at `to`, or null for a drop within half a grid step of where the node was drawn. */
export function movedNodes(existing: readonly DiagramNode[], graph: ViewGraph, id: string, to: Pos): DiagramNode[] | null {
  const from = graph.nodes.find((n) => n.id === id)?.position;
  if (!from || (snap(to.x) === from.x && snap(to.y) === from.y)) return null;
  return merged(existing, new Map(graph.nodes.map((n) => [n.id, n.id === id ? to : n.position])));
}

/** Every shown node at its drawn place (plus `existing` nodes of other layers): the seed for a new diagram. */
export const shownNodes = (existing: readonly DiagramNode[], graph: ViewGraph): DiagramNode[] => merged(existing, new Map(graph.nodes.map((n) => [n.id, n.position])));

/** Grid-snapped, deterministic positions for every shown node (dagre, left to right). */
export function autoLayout(graph: ViewGraph): Map<string, Pos> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 2 * GRID, ranksep: 4 * GRID, marginx: GRID, marginy: GRID });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of graph.nodes) g.setNode(n.id, { width: NODE_W, height: nodeHeight(rows(n)) });
  for (const e of graph.edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  // dagre gives centres; diagram coordinates are top-left corners.
  return new Map(graph.nodes.map((n) => [n.id, { x: snap(g.node(n.id).x - NODE_W / 2), y: snap(g.node(n.id).y - nodeHeight(rows(n)) / 2) }]));
}

export const autoLayoutNodes = (existing: readonly DiagramNode[], graph: ViewGraph): DiagramNode[] => merged(existing, autoLayout(graph));

export function autoLayoutOps(diagramId: string, existing: readonly DiagramNode[], graph: ViewGraph): ModelOp[] {
  return [{ op: 'setLayout', diagramId, nodes: autoLayoutNodes(existing, graph) }];
}
