// Layout ops: the only model change the diagram itself proposes. Pure; the host applies (and core snaps).
import ELK from 'elkjs/lib/elk.bundled.js';
import type { DiagramView } from '@stc/core/query';
import type { DiagramNode, ModelOp } from '@stc/schema';
import { GRID, NODE_W, nodeHeight, rowCount as rows, snap, type ViewGraph } from './graph.js';

type Pos = { x: number; y: number };

/** The nodes a view still shows: objects and tables its tag filter leaves out, or that are gone, drop out at the next layout save; ghosts stay. */
export const onView = (nodes: readonly DiagramNode[], view: Pick<DiagramView, 'objects' | 'tables'>): DiagramNode[] =>
  nodes.filter((n) => (n.ref.startsWith('obj_') ? view.objects.has(n.ref) : n.ref.startsWith('tbl_') ? view.tables.has(n.ref) : true));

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

type Size = { width: number; height: number };

const elk = new ELK();
// Header handles sit 15px down each side (theme.css `.stc-node > .react-flow__handle`); edges attach only there.
const HANDLE_Y = 15;
// Fixed options (randomSeed included) so the same graph always lays out the same.
const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.randomSeed': '1',
  'elk.padding': `[top=${GRID},left=${GRID},bottom=${GRID},right=${GRID}]`,
  'elk.spacing.nodeNode': String(2 * GRID),
  // Room for an edge label between the crow's-foot markers.
  'elk.layered.spacing.nodeNodeBetweenLayers': String(6 * GRID),
  // One layered graph, not packed components: a new unconnected object then joins a layer instead of reshuffling the packing.
  'elk.separateConnectedComponents': 'false',
  // Keep the drawn top-to-bottom order within each layer, so a re-run after adding an object barely moves the rest.
  'elk.layered.crossingMinimization.semiInteractive': 'true',
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
};

/**
 * Grid-snapped, deterministic positions for every shown node (ELK layered, left to right). Edges run parent
 * (source) to child, so parents rank first. `sizes` are measured node sizes; estimates stand in for the rest.
 */
export async function autoLayout(graph: ViewGraph, sizes: ReadonlyMap<string, Size> = new Map()): Promise<Map<string, Pos>> {
  const byId = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const size = (n: ViewGraph['nodes'][number]): Size => sizes.get(n.id) ?? { width: NODE_W, height: nodeHeight(rows(n)) };
  const out = await elk.layout({
    id: 'root',
    layoutOptions: OPTIONS,
    children: byId(graph.nodes).map((n) => ({
      id: n.id,
      ...size(n),
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS', 'elk.position': `(${n.position.x}, ${n.position.y})` },
      ports: [
        { id: `${n.id}#in`, x: 0, y: HANDLE_Y, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'WEST' } },
        { id: `${n.id}#out`, x: size(n).width, y: HANDLE_Y, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'EAST' } },
      ],
    })),
    edges: byId(graph.edges).map((e) => ({ id: e.id, sources: [`${e.source}#out`], targets: [`${e.target}#in`] })),
  });
  const at = new Map((out.children ?? []).map((c) => [c.id, { x: snap(c.x ?? 0), y: snap(c.y ?? 0) }]));
  return new Map(graph.nodes.map((n) => [n.id, at.get(n.id)!]));
}

export const autoLayoutNodes = async (existing: readonly DiagramNode[], graph: ViewGraph, sizes?: ReadonlyMap<string, Size>): Promise<DiagramNode[]> =>
  merged(existing, await autoLayout(graph, sizes));

export async function autoLayoutOps(diagramId: string, existing: readonly DiagramNode[], graph: ViewGraph): Promise<ModelOp[]> {
  return [{ op: 'setLayout', diagramId, nodes: await autoLayoutNodes(existing, graph) }];
}
