// Layout ops: the only model change the diagram itself proposes. Pure; the host applies (and core snaps).
import ELK from 'elkjs/lib/elk.bundled.js';
import type { DiagramView } from '@stc/core/query';
import type { DiagramNode, ModelOp } from '@stc/schema';
import { GAP, GRID, HANDLE_Y, LINK_GAP, NODE_W, nodeHeight, nodeWidth, rowCount as rows, snap, type ViewGraph } from './graph.js';
import { grow, labelWidth, overlaps, span, type Box } from './route.js';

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

/** Every shown node's box: its measured size, or an estimate until it is measured. */
export const nodeBoxes = (graph: ViewGraph, sizes: ReadonlyMap<string, Size> = new Map()): Map<string, Box> =>
  new Map(graph.nodes.map((n) => [n.id, { ...n.position, ...(sizes.get(n.id) ?? { width: nodeWidth(n), height: nodeHeight(rows(n)) }) }]));

/** The diagram's nodes plus a new object `ref` in the free place beside a shown box that is nearest to the box `near`. */
export function withNewNode(existing: readonly DiagramNode[], graph: ViewGraph, boxes: ReadonlyMap<string, Box>, ref: string, near: string | undefined): DiagramNode[] {
  const all = [...boxes.values()];
  const from = (near === undefined ? undefined : boxes.get(near)) ?? all.at(-1);
  // Room for a few attributes, so a box can fill up before it reaches the next one.
  const size = { width: NODE_W, height: nodeHeight(6) };
  const free = all
    .flatMap((b) => [
      { x: b.x + b.width + LINK_GAP, y: b.y },
      { x: b.x, y: b.y + Math.max(b.height, size.height) + GAP },
      { x: b.x - NODE_W - LINK_GAP, y: b.y },
      { x: b.x, y: b.y - size.height - GAP },
    ])
    .map((p) => ({ x: snap(p.x), y: snap(p.y) }))
    .filter((p) => !all.some((b) => overlaps(b, grow({ ...p, ...size }, GRID))));
  // Near `near`, but also growing the diagram least, measured on a 16:10 screen: a run of additions fills a block, not a column.
  const far = (p: Pos) => {
    const around = span([...all, { ...p, ...size }].flatMap((b) => [b, { x: b.x + b.width, y: b.y + b.height }]));
    return Math.abs(p.x - from!.x) + 2 * Math.abs(p.y - from!.y) + Math.max(around.width / 1.6, around.height);
  };
  const spot = free.reduce<Pos | undefined>((best, p) => (best && far(best) <= far(p) ? best : p), undefined) ?? { x: 0, y: 0 };
  return merged(existing, new Map([...graph.nodes.map((n) => [n.id, n.position] as const), [ref, spot]]));
}

type Viewport = Pos & { zoom: number };

/** The view that shows every box in `view`, zoomed in to at most `max`. */
export function fitBoxes(boxes: readonly Box[], view: Size, max: number): Viewport {
  const all = span(boxes.flatMap((b) => [b, { x: b.x + b.width, y: b.y + b.height }]));
  const zoom = Math.max(0.1, Math.min(max, (view.width - 2 * GRID) / all.width, (view.height - 2 * GRID) / all.height));
  return { x: view.width / 2 - (all.x + all.width / 2) * zoom, y: view.height / 2 - (all.y + all.height / 2) * zoom, zoom };
}

/**
 * The view after the diagram shrank from `before` to `view`: when every box was in sight they all stay so, else it
 * moves just enough that the box `anchor` is. Undefined when nothing has to move.
 */
export function keepInView(boxes: ReadonlyMap<string, Box>, anchor: string, now: Viewport, before: Size, view: Size): Viewport | undefined {
  const onScreen = (b: Box): Box => ({ x: b.x * now.zoom + now.x, y: b.y * now.zoom + now.y, width: b.width * now.zoom, height: b.height * now.zoom });
  const allIn = (s: Size) => [...boxes.values()].map(onScreen).every((b) => b.x >= 0 && b.y >= 0 && b.x + b.width <= s.width && b.y + b.height <= s.height);
  if (allIn(view)) return undefined;
  if (allIn(before)) return fitBoxes([...boxes.values()], view, now.zoom);
  const box = boxes.get(anchor);
  if (!box) return undefined;
  const b = onScreen(box);
  // A box larger than the view shows its start.
  const shift = (at: number, length: number, room: number) => {
    const by = at + length > room ? room - GRID - at - length : 0;
    return at + by < 0 ? GRID - at : by;
  };
  const [x, y] = [shift(b.x, b.width, view.width), shift(b.y, b.height, view.height)];
  return x || y ? { ...now, x: now.x + x, y: now.y + y } : undefined;
}

/** The place in `view` nearest to `at` where something of `size` covers no box or its dots; where none is free, the one that covers the fewest. */
export function clearSpot(at: Pos, size: Size, view: Size, boxes: readonly Box[]): Pos {
  const taken = boxes.map((b) => grow(b, GRID / 2));
  const max = { x: Math.max(0, view.width - size.width), y: Math.max(0, view.height - size.height) };
  let best = { x: Math.min(at.x, max.x), y: Math.min(at.y, max.y), covers: Infinity, far: 0 };
  for (let x = 0; x <= max.x; x += GRID)
    for (let y = 0; y <= max.y; y += GRID) {
      const covers = taken.filter((b) => overlaps(b, { x, y, ...size })).length;
      const far = Math.hypot(x - at.x, y - at.y);
      if (covers < best.covers || (covers === best.covers && far < best.far)) best = { x, y, covers, far };
    }
  return { x: best.x, y: best.y };
}

const elk = new ELK();
// Fixed options (randomSeed included) so the same graph always lays out the same.
const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.randomSeed': '1',
  'elk.padding': `[top=${GRID},left=${GRID},bottom=${GRID},right=${GRID}]`,
  'elk.spacing.nodeNode': String(2 * GRID),
  // One layered graph, not packed components: a new unconnected object then joins a layer instead of reshuffling the packing.
  'elk.separateConnectedComponents': 'false',
  // Keep the drawn top-to-bottom order within each layer, so a re-run after adding an object barely moves the rest.
  'elk.layered.crossingMinimization.semiInteractive': 'true',
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
};

type Placed = Box & { id: string };

/** Wraps a layout that is over 1600 wide and more than twice as wide as tall into rows, each layer whole and in order; the row count nearest a 16:10 screen wins. */
function wrap(placed: readonly Placed[]): readonly Placed[] {
  const layers: Placed[][] = [];
  let right = -Infinity;
  for (const n of [...placed].sort((a, b) => a.x - b.x)) {
    if (n.x >= right) layers.push([]);
    layers.at(-1)!.push(n);
    right = Math.max(right, n.x + n.width);
  }
  const inRows = (count: number) => {
    const per = Math.ceil(layers.length / count);
    const out: Placed[] = [];
    let [width, bottom] = [0, GRID - 2 * GAP];
    for (let i = 0; i < layers.length; i += per) {
      const row = layers.slice(i, i + per).flat();
      const [left, top] = [Math.min(...row.map((n) => n.x)), Math.min(...row.map((n) => n.y))];
      const moved = row.map((n) => ({ ...n, x: n.x - left + GRID, y: n.y - top + bottom + 2 * GAP }));
      out.push(...moved);
      width = Math.max(width, ...moved.map((n) => n.x + n.width));
      bottom = Math.max(...moved.map((n) => n.y + n.height));
    }
    return { out, width, ratio: width / bottom };
  };
  let best = inRows(1);
  if (best.width <= 1600 || best.ratio <= 2) return placed;
  const off = (r: { ratio: number }) => Math.abs(Math.log(r.ratio / 1.6));
  for (let count = 2; count <= layers.length; count++) {
    const next = inRows(count);
    if (off(next) >= off(best)) break;
    best = next;
  }
  return best.out;
}

/**
 * Grid-snapped, deterministic positions for every shown node (ELK layered, left to right, wide layouts wrapped). Edges run parent
 * (source) to child, so parents rank first. `sizes` are measured node sizes; estimates stand in for the rest.
 */
export async function autoLayout(graph: ViewGraph, sizes: ReadonlyMap<string, Size> = new Map()): Promise<Map<string, Pos>> {
  const byId = <T extends { id: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const boxes = nodeBoxes(graph, sizes);
  // Room between layers for the longest edge label, up to 12 grid steps.
  const label = Math.max(0, ...graph.edges.map((e) => (e.type === 'crowsfoot' ? labelWidth(e.data.label) : 0)));
  const between = GRID * Math.min(12, Math.max(6, Math.ceil(label / GRID) + 1));
  const out = await elk.layout({
    id: 'root',
    layoutOptions: { ...OPTIONS, 'elk.layered.spacing.nodeNodeBetweenLayers': String(between) },
    children: byId(graph.nodes).map((n) => ({
      id: n.id,
      width: boxes.get(n.id)!.width,
      height: boxes.get(n.id)!.height,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS', 'elk.position': `(${n.position.x}, ${n.position.y})` },
      ports: [
        { id: `${n.id}#in`, x: 0, y: HANDLE_Y, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'WEST' } },
        { id: `${n.id}#out`, x: boxes.get(n.id)!.width, y: HANDLE_Y, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'EAST' } },
      ],
    })),
    edges: byId(graph.edges).map((e) => ({ id: e.id, sources: [`${e.source}#out`], targets: [`${e.target}#in`] })),
  });
  const placed = (out.children ?? []).map((c) => ({ ...boxes.get(c.id)!, id: c.id, x: c.x ?? 0, y: c.y ?? 0 }));
  const at = new Map(wrap(placed).map((c) => [c.id, { x: snap(c.x), y: snap(c.y) }]));
  return new Map(graph.nodes.map((n) => [n.id, at.get(n.id)!]));
}

export const autoLayoutNodes = async (existing: readonly DiagramNode[], graph: ViewGraph, sizes?: ReadonlyMap<string, Size>): Promise<DiagramNode[]> =>
  merged(existing, await autoLayout(graph, sizes));

export async function autoLayoutOps(diagramId: string, existing: readonly DiagramNode[], graph: ViewGraph): Promise<ModelOp[]> {
  return [{ op: 'setLayout', diagramId, nodes: await autoLayoutNodes(existing, graph) }];
}
