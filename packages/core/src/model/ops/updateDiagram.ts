import { diagramIndex, notFound, type ModelOpDef } from './util.js';

export const updateDiagram: ModelOpDef<'updateDiagram'> = {
  op: 'updateDiagram',
  validate: (doc, op) => (diagramIndex(doc, op.id) < 0 ? notFound('/diagrams', op.id, 'diagram') : []),
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.map((d) => (d.id === op.id ? { ...d, name: op.set.name } : d)) }),
  inverse: (doc, op) => [{ op: 'updateDiagram', id: op.id, set: { name: doc.diagrams[diagramIndex(doc, op.id)]!.name } }],
};
