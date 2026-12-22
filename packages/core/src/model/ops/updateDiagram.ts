import { diagramIndex, notFound, patch, unpatch, type ModelOpDef } from './util.js';

export const updateDiagram: ModelOpDef<'updateDiagram'> = {
  op: 'updateDiagram',
  validate: (doc, op) => (diagramIndex(doc, op.id) < 0 ? notFound('/diagrams', op.id, 'diagram') : []),
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.map((d) => (d.id === op.id ? patch(d, op.set, op.unset) : d)) }),
  inverse: (doc, op) => [{ op: 'updateDiagram', id: op.id, ...unpatch(doc.diagrams[diagramIndex(doc, op.id)]!, op.set, op.unset) }],
};
