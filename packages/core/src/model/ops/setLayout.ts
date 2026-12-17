import type { DiagramNode, ModelDoc } from '@stc/schema';
import { diagramIndex, notFound, objectIndex, type ModelOpDef } from './util.js';

/**
 * Local node refs must exist: objects, and generated tables (D65). A table node the diagram already holds may
 * stay after re-physicalization removed its table (dropped on the next layout save). Qualified refs are
 * checked by the rules (#10).
 */
export const missingNodes = (doc: ModelDoc, nodes: readonly DiagramNode[], kept: readonly DiagramNode[] = []) =>
  nodes.flatMap((n) => {
    if (n.ref.includes(':')) return [];
    if (!n.ref.startsWith('tbl_')) return objectIndex(doc, n.ref) >= 0 ? [] : notFound('/objects', n.ref, 'object');
    return doc.physical.some((t) => t.id === n.ref) || kept.some((k) => k.ref === n.ref) ? [] : notFound('/physical', n.ref, 'table');
  });

/** Replaces the diagram's nodes (replace, not upsert, so the inverse is exact). Coordinates snap to the grid in normalize. */
export const setLayout: ModelOpDef<'setLayout'> = {
  op: 'setLayout',
  validate(doc, op) {
    const di = diagramIndex(doc, op.diagramId);
    if (di < 0) return notFound('/diagrams', op.diagramId, 'diagram');
    return missingNodes(doc, op.nodes, doc.diagrams[di]!.nodes);
  },
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.map((d) => (d.id === op.diagramId ? { ...d, nodes: op.nodes } : d)) }),
  inverse: (doc, op) => [{ op: 'setLayout', diagramId: op.diagramId, nodes: doc.diagrams[diagramIndex(doc, op.diagramId)]!.nodes }],
};
