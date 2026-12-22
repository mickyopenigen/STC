// #214: a readable diagram. Nine fictional objects with links running both ways through the list.
import { describe, expect, it } from 'vitest';
import type { ModelDoc } from '@stc/schema';
import { expectGolden } from '../../../tools/golden.js';
import { buildGraph, GRID, type ViewGraph } from '../src/view/graph.js';
import { autoLayout, nodeBoxes, withNewNode } from '../src/view/layout.js';
import { labelBox, overlaps, routeEdges, segments, type Box, type Route } from '../src/view/route.js';
import { exampleModel } from './examples.js';

const NAMES = ['Business Customer', 'Guarantee', 'Loan', 'Loan Application', 'Ownership', 'Payment', 'Person', 'Product', 'Repayment Schedule'];
const LINKS = [[0, 3], [0, 4], [3, 2], [1, 2], [2, 5], [8, 2], [1, 6], [4, 6], [7, 3], [5, 8]] as const;
const slug = (n: string) => n.toLowerCase().replaceAll(' ', '_');

function model(names: readonly string[], links: readonly (readonly [number, number])[]): ModelDoc {
  const doc = structuredClone(exampleModel('customer'));
  doc.diagrams = [];
  doc.physical = [];
  doc.objects = names.map((n, i) => ({
    id: `obj_${slug(n)}`,
    name: n,
    layers: ['conceptual', 'logical'],
    attributes: Array.from({ length: 1 + ((i * 2) % 6) }, (_, k) => ({ id: `att_${slug(n)}_${k}`, name: `Field ${k}`, logicalType: 'string' })),
  })) as ModelDoc['objects'];
  doc.relationships = links.map(([f, t]) => ({ id: `rel_${f}_${t}`, name: `${names[t]} ${names[f]}`, from: `obj_${slug(names[f]!)}`, to: `obj_${slug(names[t]!)}`, cardinality: '1:N' })) as ModelDoc['relationships'];
  return doc;
}

const lending = model(NAMES, LINKS);
const at = (doc: ModelDoc, positions: Map<string, { x: number; y: number }>): ModelDoc => ({ ...doc, diagrams: [{ id: 'dgm_main', name: 'Main', nodes: [...positions].map(([ref, p]) => ({ ref, ...p })) }] });
const edgesOf = (g: ViewGraph) => g.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, label: e.data.label }));

/** Everything drawn on top of something else, in words. */
function clashes(g: ViewGraph, boxes: Map<string, Box>, routes: Map<string, Route>): string[] {
  const out: string[] = [];
  const labels = edgesOf(g).map((e) => [e.id, labelBox(routes.get(e.id)!.label, e.label)] as const);
  const all = [...boxes];
  labels.forEach(([id, l], i) => {
    for (const [other, m] of labels.slice(i + 1)) if (overlaps(l, m)) out.push(`label ${id} on label ${other}`);
    for (const [box, b] of all) if (overlaps(l, b)) out.push(`label ${id} on box ${box}`);
  });
  for (const [id, r] of routes) for (const [box, b] of all) if (segments(r.points).some((s) => overlaps(s, b))) out.push(`line ${id} on box ${box}`);
  all.forEach(([id, b], i) => all.slice(i + 1).forEach(([other, c]) => overlaps(b, c) && out.push(`box ${id} on box ${other}`)));
  return out;
}

describe('nine objects with links both ways (#214)', () => {
  it.each(['conceptual', 'logical'] as const)('%s: nothing is drawn over anything else, as placed by default and by auto-layout', async (layer) => {
    const g = buildGraph(lending, layer);
    const placed = buildGraph(at(lending, await autoLayout(g)), layer);
    for (const graph of [g, placed]) {
      const boxes = nodeBoxes(graph);
      const routes = routeEdges(boxes, edgesOf(graph));
      expect(routes.size).toBe(LINKS.length);
      expect(clashes(graph, boxes, routes)).toEqual([]);
    }
  });

  it('auto-layout wraps into rows and is stable (golden: positions, routes and label places)', async () => {
    const out: Record<string, unknown> = {};
    for (const layer of ['conceptual', 'logical'] as const) {
      const positions = await autoLayout(buildGraph(lending, layer));
      const g = buildGraph(at(lending, positions), layer);
      const boxes = [...nodeBoxes(g).values()];
      for (const b of boxes) expect([b.x % GRID, b.y % GRID]).toEqual([0, 0]);
      const [w, h] = [Math.max(...boxes.map((b) => b.x + b.width)), Math.max(...boxes.map((b) => b.y + b.height))];
      expect(w / h).toBeLessThan(2.5);
      out[layer] = { positions: Object.fromEntries(positions), routes: Object.fromEntries(routeEdges(nodeBoxes(g), edgesOf(g))) };
    }
    expectGolden(import.meta.url, 'nine-objects.layout.json', `${JSON.stringify(out, null, 2)}\n`);
  });

  it('routes the same whatever order the edges come in', () => {
    const g = buildGraph(lending, 'logical');
    const sorted = (r: Map<string, Route>) => [...r].sort(([a], [b]) => (a < b ? -1 : 1));
    expect(sorted(routeEdges(nodeBoxes(g), edgesOf(g).reverse()))).toEqual(sorted(routeEdges(nodeBoxes(g), edgesOf(g))));
  });
});

describe('withNewNode', () => {
  const add = (doc: ModelDoc, name: string, near?: string) => {
    const g = buildGraph(doc, 'logical');
    const nodes = withNewNode(doc.diagrams[0]?.nodes ?? [], g, nodeBoxes(g), `obj_${slug(name)}`, near);
    return { nodes, spot: nodes.find((n) => n.ref === `obj_${slug(name)}`)! };
  };

  it('places it beside the given object, on the grid, and keeps every other box where it is drawn', () => {
    const g = buildGraph(lending, 'logical');
    for (const near of g.nodes) {
      const { nodes, spot } = add(lending, 'New object', near.id);
      expect([Math.abs(spot.x % GRID), Math.abs(spot.y % GRID)]).toEqual([0, 0]);
      for (const n of g.nodes) expect(nodes).toContainEqual({ ref: n.id, ...n.position });
      const box = { x: spot.x, y: spot.y, width: 260, height: 172 };
      expect([...nodeBoxes(g)].filter(([, b]) => overlaps(b, box))).toEqual([]);
    }
    // Loan Application ends the first row: the nearest free place is right above it.
    const last = g.nodes.find((n) => n.id === 'obj_loan_application')!.position;
    expect(add(lending, 'New object', 'obj_loan_application').spot).toMatchObject({ x: last.x, y: last.y - 240 });
  });

  it('fills a block, not a column, when objects are added one after another, and starts at the origin', () => {
    let doc = model([], []);
    let last: string | undefined;
    for (const name of NAMES) {
      const { nodes, spot } = add(doc, name, last);
      if (!last) expect(spot).toMatchObject({ x: 0, y: 0 });
      last = spot.ref;
      doc = { ...doc, objects: [...doc.objects, { ...lending.objects.find((o) => o.name === name)!, attributes: [] }], diagrams: [{ id: 'dgm_main', name: 'Main', nodes }] };
    }
    const boxes = nodeBoxes(buildGraph(doc, 'logical'));
    expect(new Set([...boxes.values()].map((b) => b.x)).size).toBe(3);
    expect(new Set([...boxes.values()].map((b) => b.y)).size).toBe(3);
  });
});

it('routes a large model (500 objects, 700 relationships) in a fraction of a second', () => {
  const links = Array.from({ length: 700 }, (_, i) => [(i * 7) % 500, (i * 7 + 1 + ((i * 13) % 40)) % 500] as const);
  const g = buildGraph(model(Array.from({ length: 500 }, (_, i) => `Entity ${i}`), links), 'logical');
  // The best of three: the time the code needs, not what else the machine is doing.
  const runs = [1, 2, 3].map(() => {
    const start = performance.now();
    expect(routeEdges(nodeBoxes(g), edgesOf(g)).size).toBe(g.edges.length);
    return performance.now() - start;
  });
  const ms = Math.min(...runs);
  console.log(JSON.stringify({ metric: 'canvas.route', ms: Math.round(ms) }));
  // About 300 ms on a free machine; the slack is for a busy one. Comparing every way with every line took over 2 s.
  expect(ms).toBeLessThan(1500);
});
