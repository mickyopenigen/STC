import { describe, expect, it } from 'vitest';
import type { ModelDoc } from '@stc/schema';
import { buildGraph, clearOverlaps, ends, GRID, nodeHeight, nodeWidth, rowCount, typeLabel, VIEW_LAYERS, type ObjectNodeData, type TableNodeData } from '../src/view/graph.js';
import { overlaps } from '../src/view/route.js';
import { exampleModel, exampleModels, exampleRegistry } from './examples.js';

describe('buildGraph', () => {
  it.each(exampleModels)('%s: every layer projects, on the grid, with edges between shown nodes', (_, doc) => {
    for (const layer of VIEW_LAYERS) {
      const g = buildGraph(doc, layer, { registry: exampleRegistry });
      const ids = new Set(g.nodes.map((n) => n.id));
      expect(ids.size).toBe(g.nodes.length);
      for (const n of g.nodes) expect([n.position.x % GRID, n.position.y % GRID]).toEqual([0, 0]);
      for (const e of g.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
      expect(buildGraph(doc, layer, { registry: exampleRegistry })).toEqual(g); // deterministic
    }
  });

  it('logical layer shows attributes with type, key and required flag', () => {
    const g = buildGraph(exampleModel('customer'), 'logical');
    const customer = g.nodes.find((n) => n.id === 'obj_customer')!.data as ObjectNodeData;
    expect(customer.attributes![0]).toEqual({ id: 'att_customer_number', name: 'Customer number', type: 'string(12)', key: 'primary', nullable: false });
    expect(g.edges).toEqual([
      { id: 'rel_customer_address', source: 'obj_customer', target: 'obj_address', type: 'crowsfoot', data: {
          label: 'Customer address',
          fromEnd: 'many',
          toEnd: 'many',
          title: 'Each Customer has many Address; each Address belongs to many Customer.\nNeither object holds a foreign key: table customer_address links them, with a foreign key to each.',
        },
      },
    ]);
  });

  it('conceptual layer hides attributes and shows only conceptual objects', () => {
    const doc: ModelDoc = structuredClone(exampleModel('customer'));
    doc.objects[1]!.layers = ['conceptual', 'logical'];
    const g = buildGraph(doc, 'conceptual');
    expect(g.nodes.map((n) => [n.id, (n.data as ObjectNodeData).attributes])).toEqual([['obj_customer', null]]);
    expect(g.edges).toEqual([]); // the other end is not conceptual
  });

  it('uses diagram positions when present', () => {
    const doc: ModelDoc = structuredClone(exampleModel('customer'));
    doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 400, y: 200 }] }];
    const g = buildGraph(doc, 'logical');
    expect(g.nodes.find((n) => n.id === 'obj_customer')!.position).toEqual({ x: 400, y: 200 });
    expect(g.nodes.find((n) => n.id === 'obj_address')!.position.y).toBeGreaterThan(200); // placed below
    expect(buildGraph(doc, 'physical').nodes.find((n) => n.id === 'tbl_customer')!.position).toEqual({ x: 400, y: 200 });
  });

  it('physical layer shows generated tables, PK/FK flags and FK edges (cross-model targets skipped)', () => {
    const g = buildGraph(exampleModel('customer'), 'physical', { registry: exampleRegistry });
    expect(g.nodes.map((n) => [n.id, (n.data as TableNodeData).pattern])).toEqual([
      ['tbl_address', '1:1'],
      ['tbl_customer', 'scd2'],
      ['tbl_customer_address', 'bridge'],
      ['tbl_holds', 'bridge'],
    ]);
    const bridge = g.nodes.find((n) => n.id === 'tbl_customer_address')!.data as TableNodeData;
    expect(bridge.columns.every((c) => c.fk)).toBe(true);
    expect(g.edges.map((e) => [e.source, e.target, e.data.fromEnd, e.data.toEnd])).toEqual([
      ['tbl_customer', 'tbl_customer_address', 'one', 'many'],
      ['tbl_address', 'tbl_customer_address', 'one', 'many'],
      ['tbl_customer', 'tbl_holds', 'one', 'many'],
    ]);
    // Labelled with the relationship or registry link name, not its id (#119).
    expect(g.edges.map((e) => e.data.label)).toEqual(['Customer address', 'Customer address', 'holds']);
  });

  it('pushes a box down below one that grew over it, and leaves clear boxes alone (#119)', () => {
    const doc: ModelDoc = structuredClone(exampleModel('customer'));
    // Customer (several attributes) sits just above Address and overlaps it: Address moves below it, a grid step clear.
    doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref: 'obj_customer', x: 0, y: 0 }, { ref: 'obj_address', x: 100, y: 60 }] }];
    const g = buildGraph(doc, 'logical');
    const rows = doc.objects.find((o) => o.id === 'obj_customer')!.attributes.length;
    const address = g.nodes.find((n) => n.id === 'obj_address')!.position;
    expect(address.x).toBe(100);
    expect(address.y).toBeGreaterThanOrEqual(nodeHeight(rows) + GRID);
    expect(address.y % GRID).toBe(0);
    expect(clearOverlaps(g.nodes)).toBe(g.nodes); // already clear: same array, nothing moves
    doc.diagrams[0]!.nodes[1] = { ref: 'obj_address', x: 300, y: 60 }; // beside it: untouched
    expect(buildGraph(doc, 'logical').nodes.find((n) => n.id === 'obj_address')!.position).toEqual({ x: 300, y: 60 });
  });

  it('gives a table with foreign-key tags the width it needs, so the next one is not drawn over it (#214)', () => {
    const g = buildGraph(exampleModel('customer'), 'physical');
    // Each edge says in names which table holds the key (#207).
    for (const e of g.edges) expect(`${e.data.label}. ${e.type === 'crowsfoot' ? e.data.title : ''}`).toMatch(/holds the foreign key: (?!.*\b(obj|tbl|col|lnk|rel)_)/);
    const boxes = g.nodes.map((n) => ({ ...n.position, width: nodeWidth(n), height: nodeHeight(rowCount(n)) }));
    expect(Math.max(...boxes.map((b) => b.width))).toBeGreaterThan(400);
    boxes.forEach((b, i) => boxes.slice(i + 1).forEach((c) => expect(overlaps(b, c)).toBe(false)));
  });
});

describe('labels', () => {
  it('crow’s-foot ends per cardinality', () => {
    expect([ends('1:1'), ends('1:N'), ends('M:N')]).toEqual([
      { fromEnd: 'one', toEnd: 'one' },
      { fromEnd: 'one', toEnd: 'many' },
      { fromEnd: 'many', toEnd: 'many' },
    ]);
  });
  it('type labels carry length and precision', () => {
    expect(typeLabel({ logicalType: 'decimal', precision: 18, scale: 2 })).toBe('decimal(18,2)');
    expect(typeLabel({ logicalType: 'decimal', precision: 9 })).toBe('decimal(9)');
    expect(typeLabel({ logicalType: 'date' })).toBe('date');
  });
});
