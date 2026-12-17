import { describe, expect, it } from 'vitest';
import type { ModelDoc } from '@stc/schema';
import { buildGraph, GRID, type GhostNodeData } from '../src/view/graph.js';
import { landscapeGraph } from '../src/view/landscape.js';
import { autoLayout, autoLayoutOps, moveOps } from '../src/view/layout.js';
import { exampleModel, exampleModels, exampleRegistry } from './examples.js';

function withDiagram(id: string, nodes: { ref: string; x: number; y: number }[] = []): ModelDoc {
  const doc = structuredClone(exampleModel(id));
  doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes }];
  return doc;
}

describe('autoLayout', () => {
  it.each(exampleModels)('%s: grid-snapped, deterministic, one position per shown node', (_, doc) => {
    const g = buildGraph(doc, 'logical');
    const a = autoLayout(g);
    expect([...a.keys()]).toEqual(g.nodes.map((n) => n.id));
    for (const p of a.values()) expect([p.x % GRID, p.y % GRID]).toEqual([0, 0]);
    expect(autoLayout(buildGraph(structuredClone(doc), 'logical'))).toEqual(a);
  });

  it('emits one setLayout sorted by ref that keeps nodes hidden on this layer', () => {
    const doc = withDiagram('customer', [{ ref: 'obj_zz_hidden', x: 600, y: 600 }]);
    const ops = autoLayoutOps('dgm_main', doc.diagrams[0]!.nodes, buildGraph(doc, 'logical'));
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
      { id: 'lnk_holds', source: 'customer:obj_customer', target: 'product:obj_account', type: 'crowsfoot', data: { label: 'holds', fromEnd: 'many', toEnd: 'many' } },
    ]);
    for (const n of g.nodes) expect([n.position.x % GRID, n.position.y % GRID]).toEqual([0, 0]);
  });
});
