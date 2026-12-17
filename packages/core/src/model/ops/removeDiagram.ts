import { diagramIndex, notFound, type ModelOpDef } from './util.js';

/** Inverse of addDiagram. Nothing in a model refers to a diagram, so there is no reference check. */
export const removeDiagram: ModelOpDef<'removeDiagram'> = {
  op: 'removeDiagram',
  validate: (doc, op) => (diagramIndex(doc, op.id) < 0 ? notFound('/diagrams', op.id, 'diagram') : []),
  apply: (doc, op) => ({ ...doc, diagrams: doc.diagrams.filter((d) => d.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addDiagram', ...doc.diagrams[diagramIndex(doc, op.id)]! }],
};
