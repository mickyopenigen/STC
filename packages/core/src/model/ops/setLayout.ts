import type { DiagramNode, ModelDoc } from '@stc/schema';
import { diagramIndex, notFound, objectIndex, type ModelOpDef } from './util.js';

/** Local node refs must exist; qualified refs are checked by the rules (#10). */
export const missingNodes = (doc: ModelDoc, nodes: readonly DiagramNode[]) =>
  nodes.flatMap((n) => (n.ref.includes(':') || objectIndex(doc, n.ref) >= 0 ? [] : notFound('/objects', n.ref, 'object')));

/** Replaces the diagram's nodes (replace, not upsert, so the inverse is exact). Coordinates snap to the grid in normalize. */
export const setLayout: ModelOpDef<'setLayout'> = {
  op: 'setLayout',
  validate(doc, op) {
    if (diagramIndex(doc, op.diagramId) < 0) return notFound('/diagrams', op.diagramId, 'diagram');
    return missingNodes(doc, op.nodes);
  },
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.map((d) => (d.id === op.diagramId ? { ...d, nodes: op.nodes } : d)) }),
  inverse: (doc, op) => [{ op: 'setLayout', diagramId: op.diagramId, nodes: doc.diagrams[diagramIndex(doc, op.diagramId)]!.nodes }],
};
