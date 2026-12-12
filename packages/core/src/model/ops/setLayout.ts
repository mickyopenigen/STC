import { notFound, objectIndex, type ModelOpDef } from './util.js';

const diagramIndex = (doc: { diagrams: { id: string }[] }, id: string): number => doc.diagrams.findIndex((d) => d.id === id);

/**
 * Replaces the diagram's nodes (replace, not upsert, so the inverse is exact). Coordinates snap to
 * the grid in normalize. Local node refs must exist; qualified refs are checked by the rules (#10).
 */
export const setLayout: ModelOpDef<'setLayout'> = {
  op: 'setLayout',
  validate(doc, op) {
    if (diagramIndex(doc, op.diagramId) < 0) return notFound('/diagrams', op.diagramId, 'diagram');
    return op.nodes.flatMap((n) => (n.ref.includes(':') || objectIndex(doc, n.ref) >= 0 ? [] : notFound('/objects', n.ref, 'object')));
  },
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.map((d) => (d.id === op.diagramId ? { ...d, nodes: op.nodes } : d)) }),
  inverse: (doc, op) => [{ op: 'setLayout', diagramId: op.diagramId, nodes: doc.diagrams[diagramIndex(doc, op.diagramId)]!.nodes }],
};
