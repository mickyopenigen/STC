import { describe, expect, it } from 'vitest';
import type { ModelDoc } from '@stc/schema';
import { buildGraph, GRID, NODE_W, nodeHeight, rowCount, type GhostNodeData, type ViewGraph } from '../src/view/graph.js';
import { expectGolden } from '../../../tools/golden.js';
import { landscapeGraph } from '../src/view/landscape.js';
import { autoLayout, autoLayoutOps, clearSpot, fitBoxes, keepInView, moveOps } from '../src/view/layout.js';
import { exampleModel, exampleModels, exampleRegistry } from './examples.js';

function withDiagram(id: string, nodes: { ref: string; x: number; y: number }[] = []): ModelDoc {
  const doc = structuredClone(exampleModel(id));
  doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes }];
  return doc;
}

describe('keepInView (#313)', () => {
  const box = (x: number, y: number) => ({ x, y, width: 200, height: 100 });
  const [wide, narrow] = [{ width: 1200, height: 600 }, { width: 800, height: 600 }];
  const at = (b: ReturnType<typeof box>, v: { x: number; y: number; zoom: number }) => ({ left: b.x * v.zoom + v.x, right: (b.x + b.width) * v.zoom + v.x, top: b.y * v.zoom + v.y, bottom: (b.y + b.height) * v.zoom + v.y });
  const now = { x: 0, y: 0, zoom: 1 };

  it('fits every box beside the panel when all were in sight, without zooming in', () => {
    const boxes = new Map([['a', box(20, 20)], ['b', box(900, 300)]]);
    const v = keepInView(boxes, 'a', now, wide, narrow)!;
    expect(v.zoom).toBeLessThan(1);
    for (const b of boxes.values()) {
      const s = at(b, v);
      expect(s.left >= 0 && s.top >= 0 && s.right <= narrow.width && s.bottom <= narrow.height).toBe(true);
    }
    expect(fitBoxes([box(0, 0)], wide, 1)).toEqual({ x: 500, y: 250, zoom: 1 });
  });

  it('changes nothing when nothing ends up behind the panel', () => {
    expect(keepInView(new Map([['a', box(20, 20)]]), 'a', now, wide, narrow)).toBeUndefined();
  });

  it('with boxes already out of sight, moves just enough to show the one being edited, on any side', () => {
    const with_ = (b: ReturnType<typeof box>) => keepInView(new Map([['a', b], ['far', box(5000, 0)]]), 'a', now, wide, narrow);
    expect(with_(box(700, 20))).toEqual({ x: -120, y: 0, zoom: 1 });
    expect(with_(box(-50, -30))).toEqual({ x: 70, y: 50, zoom: 1 });
    expect(with_(box(300, 20))).toBeUndefined();
    // Larger than the view: its start shows.
    expect(keepInView(new Map([['a', { ...box(100, 0), width: 2000 }], ['far', box(5000, 0)]]), 'a', now, wide, narrow)).toEqual({ x: -80, y: 0, zoom: 1 });
  });
});

describe('clearSpot (#301)', () => {
  const [size, view] = [{ width: 300, height: 200 }, { width: 1000, height: 600 }];
  it('takes the nearest place that covers no box', () => {
    // A column of boxes with the drop on the first one's left dot.
    const boxes = [0, 200, 400].map((y) => ({ x: 400, y, width: 100, height: 150 }));
    expect(clearSpot({ x: 400, y: 20 }, size, view, boxes)).toEqual({ x: 520, y: 20 });
    expect(clearSpot({ x: 40, y: 20 }, size, view, boxes)).toEqual({ x: 40, y: 20 });
  });
  it('covers as few boxes as it can when none is free, and stays inside a view that is too small', () => {
    const boxes = [{ x: 0, y: 0, width: 1000, height: 600 }, { x: 0, y: 0, width: 500, height: 600 }];
    expect(clearSpot({ x: 100, y: 100 }, size, view, boxes)).toEqual({ x: 520, y: 100 });
    expect(clearSpot({ x: 90, y: 90 }, size, { width: 100, height: 100 }, [])).toEqual({ x: 0, y: 0 });
  });
});

// A chain of 1:N parents and children with no 1:1 pairs, stored with children before parents by id, plus a loner.
function synthetic(extra: string[] = []): ModelDoc {
  const doc = withDiagram('customer');
  const names = ['a_child', 'b_child', 'c_mid', 'd_root', 'e_mid', 'f_leaf', 'g_alone', ...extra];
  doc.objects = names.map((n, i) => ({
    id: `obj_${n}`,
    name: n,
    layers: ['logical'],
    attributes: Array.from({ length: 1 + (i % 4) }, (_, k) => ({ id: `att_${n}_${k}`, name: `${n} ${k}`, logicalType: 'string' })),
  })) as unknown as ModelDoc['objects'];
  const rel = (from: string, to: string) => ({ id: `rel_${from}_${to}`, name: `${from} ${to}`, from: `obj_${from}`, to: `obj_${to}`, cardinality: '1:N' });
  doc.relationships = [rel('d_root', 'c_mid'), rel('d_root', 'e_mid'), rel('c_mid', 'a_child'), rel('e_mid', 'b_child'), rel('e_mid', 'f_leaf')] as ModelDoc['relationships'];
  return doc;
}

const boxes = (g: ViewGraph, at: Map<string, { x: number; y: number }>) =>
  g.nodes.map((n) => ({ id: n.id, ...at.get(n.id)!, w: NODE_W, h: nodeHeight(rowCount(n)) }));

describe('autoLayout', () => {
  it.each(exampleModels)('%s: grid-snapped, deterministic, one position per shown node, on both layers', async (file, doc) => {
    const out: Record<string, Record<string, { x: number; y: number }>> = {};
    for (const layer of ['logical', 'physical'] as const) {
      const g = buildGraph(doc, layer);
      const a = await autoLayout(g);
      expect([...a.keys()]).toEqual(g.nodes.map((n) => n.id));
      for (const p of a.values()) expect([p.x % GRID, p.y % GRID]).toEqual([0, 0]);
      expect(await autoLayout(buildGraph(structuredClone(doc), layer))).toEqual(a);
      out[layer] = Object.fromEntries(a);
    }
    expectGolden(import.meta.url, `${file.split('/')[0]}.layout.json`, `${JSON.stringify(out, null, 2)}\n`);
  });

  it('puts parents left of children, whatever the stored direction (logical from, physical referenced table)', async () => {
    const product = exampleModel('product');
    const logical = await autoLayout(buildGraph(product, 'logical'));
    expect(logical.get('obj_account')!.x + NODE_W).toBeLessThan(logical.get('obj_loan')!.x);
    // tbl_loan holds the FK to tbl_account: the referenced table is the parent.
    const physical = await autoLayout(buildGraph(product, 'physical'));
    expect(physical.get('tbl_account')!.x + NODE_W).toBeLessThan(physical.get('tbl_loan')!.x);
    const g = buildGraph(synthetic(), 'logical');
    const at = await autoLayout(g);
    for (const e of g.edges) expect(at.get(e.source)!.x).toBeLessThan(at.get(e.target)!.x);
  });

  it('ranks a supertype before its subtypes (generalisation edges, #147)', async () => {
    // No relationships, and the supertype sorts after its subtypes by id: only the generalisation edges order them.
    const doc = synthetic();
    doc.relationships = [];
    for (const o of doc.objects) if (o.id === 'obj_a_child' || o.id === 'obj_b_child') o.supertype = 'obj_f_leaf';
    const g = buildGraph(doc, 'logical');
    expect(g.edges.map((e) => `${e.type} ${e.source}>${e.target}`)).toEqual(['generalisation obj_f_leaf>obj_a_child', 'generalisation obj_f_leaf>obj_b_child']);
    const at = await autoLayout(g);
    for (const sub of ['obj_a_child', 'obj_b_child']) expect(at.get('obj_f_leaf')!.x + NODE_W).toBeLessThan(at.get(sub)!.x);
  });

  it('lays a 1:1 pair side by side with a straight edge (equal header handle y)', async () => {
    const doc = withDiagram('customer');
    doc.relationships = [{ ...doc.relationships[0]!, cardinality: '1:1' }];
    const at = await autoLayout(buildGraph(doc, 'logical'));
    expect(at.get('obj_customer')!.y).toBe(at.get('obj_address')!.y);
    expect(at.get('obj_customer')!.x).toBeLessThan(at.get('obj_address')!.x);
  });

  it('leaves no two boxes overlapping', async () => {
    const g = buildGraph(synthetic(), 'logical');
    const b = boxes(g, await autoLayout(g));
    for (const p of b) for (const q of b) if (p.id < q.id) expect(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h, `${p.id} / ${q.id}`).toBe(false);
  });

  it('moves laid-out nodes at most six grid steps when one object is added and auto-layout runs again', async () => {
    const before = synthetic();
    const first = await autoLayout(buildGraph(before, 'logical'));
    const after = synthetic(['h_new']);
    after.relationships.push({ id: 'rel_new', name: 'new', from: 'obj_e_mid', to: 'obj_h_new', cardinality: '1:N' } as ModelDoc['relationships'][number]);
    // The new object has no diagram position yet: buildGraph places it below the rest, as the canvas would.
    after.diagrams[0]!.nodes = [...first].map(([ref, p]) => ({ ref, ...p }));
    const second = await autoLayout(buildGraph(after, 'logical'));
    const moved = [...first].map(([id, p]) => Math.max(Math.abs(second.get(id)!.x - p.x), Math.abs(second.get(id)!.y - p.y)) / GRID);
    // A parent recentring over its new child is the most that moves (the + Add attribute row makes each child a row taller).
    expect(Math.max(...moved)).toBeLessThanOrEqual(6);
    // Run again with nothing added: nothing moves.
    after.diagrams[0]!.nodes = [...second].map(([ref, p]) => ({ ref, ...p }));
    expect(await autoLayout(buildGraph(after, 'logical'))).toEqual(second);
  });

  it('emits one setLayout sorted by ref that keeps nodes hidden on this layer', async () => {
    const doc = withDiagram('customer', [{ ref: 'obj_zz_hidden', x: 600, y: 600 }]);
    const ops = await autoLayoutOps('dgm_main', doc.diagrams[0]!.nodes, buildGraph(doc, 'logical'));
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    expect(op.op === 'setLayout' && op.nodes.map((n) => n.ref)).toEqual(['obj_address', 'obj_customer', 'obj_zz_hidden']);
    expect(op.op === 'setLayout' && op.nodes.at(-1)).toEqual({ ref: 'obj_zz_hidden', x: 600, y: 600 });
  });
});

describe('moveOps', () => {
  const doc = withDiagram('customer', [
    { ref: 'obj_customer', x: 0, y: 0 },
    { ref: 'obj_address', x: 400, y: 0 },
  ]);
  const graph = buildGraph(doc, 'logical');
  const nodes = doc.diagrams[0]!.nodes;

  // P1 acceptance: dragging a node by less than the grid size produces no file change.
  it('is null for a drop within half a grid step of where the node was', () => {
    expect(moveOps('dgm_main', nodes, graph, 'obj_customer', { x: 9, y: -9 })).toBeNull();
  });

  it('snaps the drop and persists every shown node', () => {
    expect(moveOps('dgm_main', nodes, graph, 'obj_customer', { x: 31, y: 47 })).toEqual([
      {
        op: 'setLayout',
        diagramId: 'dgm_main',
        nodes: [
          { ref: 'obj_address', x: 400, y: 0 },
          { ref: 'obj_customer', x: 40, y: 40 },
        ],
      },
    ]);
  });

  it('physical layer: a moved table is saved by tbl_ id, keeps the logical nodes and is drawn there next time (D65)', () => {
    const phys = buildGraph(doc, 'physical');
    const at = phys.nodes.find((n) => n.id === 'tbl_customer')!.position;
    expect(moveOps('dgm_main', nodes, phys, 'tbl_customer', { x: at.x + 9, y: at.y })).toBeNull();
    const [op] = moveOps('dgm_main', nodes, phys, 'tbl_customer', { x: 1000, y: 1000 })!;
    if (op?.op !== 'setLayout') throw new Error('expected setLayout');
    expect(op.nodes).toContainEqual({ ref: 'tbl_customer', x: 1000, y: 1000 });
    expect(op.nodes).toEqual(expect.arrayContaining(nodes));
    const after = { ...doc, diagrams: [{ ...doc.diagrams[0]!, nodes: op.nodes }] };
    expect(buildGraph(after, 'physical').nodes.find((n) => n.id === 'tbl_customer')!.position).toEqual({ x: 1000, y: 1000 });
    // The logical layer still reads the object's own position.
    expect(buildGraph(after, 'logical').nodes.find((n) => n.id === 'obj_customer')!.position).toEqual({ x: 0, y: 0 });
  });
});

describe('ghost nodes', () => {
  const doc = withDiagram('customer', [{ ref: 'product:obj_account', x: 800, y: 0 }]);
  const account = exampleModel('product').objects.find((o) => o.id === 'obj_account')!;

  it('render a diagram ref into another model, with the host-resolved object', () => {
    const g = buildGraph(doc, 'logical', { registry: exampleRegistry, ghosts: [{ ref: 'product:obj_account', object: account, path: '/objects/0' }] });
    const ghost = g.nodes.find((n) => n.id === 'product:obj_account')!;
    expect(ghost.type).toBe('ghost');
    expect(ghost.position).toEqual({ x: 800, y: 0 });
    const data = ghost.data as GhostNodeData;
    expect([data.name, data.modelId, data.objectId, data.path, data.attributes?.length]).toEqual(['Account', 'product', 'obj_account', '/objects/0', 3]);
    // The registry link from this model's Customer to the ghost is drawn.
    expect(g.edges.find((e) => e.id === 'lnk_holds')).toMatchObject({ source: 'obj_customer', target: 'product:obj_account', data: { fromEnd: 'many', toEnd: 'many' } });
  });

  it('fall back to the object id when the host did not resolve them, and stay off the physical layer', () => {
    const g = buildGraph(doc, 'logical');
    expect((g.nodes.find((n) => n.id === 'product:obj_account')!.data as GhostNodeData).name).toBe('obj_account');
    expect(buildGraph(doc, 'physical').nodes.some((n) => n.type === 'ghost')).toBe(false);
  });
});

describe('landscapeGraph', () => {
  it('clusters registry models and draws links between their objects', () => {
    const g = landscapeGraph(exampleRegistry, exampleModel('customer'));
    expect(g.nodes.filter((n) => n.type === 'cluster').map((n) => n.id)).toEqual(['model:customer', 'model:product', 'model:reference']);
    expect(g.nodes.filter((n) => n.type === 'member').map((n) => [n.id, n.data.name])).toEqual([
      ['customer:obj_customer', 'Customer'],
      ['product:obj_account', 'obj_account'],
    ]);
    expect(g.edges).toEqual([
      { id: 'lnk_holds', source: 'customer:obj_customer', target: 'product:obj_account', type: 'crowsfoot', ariaLabel: 'holds. Each Customer has many obj_account; each obj_account belongs to many Customer.', data: { title: 'Each Customer has many obj_account; each obj_account belongs to many Customer.', label: 'holds', fromEnd: 'many', toEnd: 'many' } },
    ]);
    for (const n of g.nodes) expect([n.position.x % GRID, n.position.y % GRID]).toEqual([0, 0]);
  });
});
