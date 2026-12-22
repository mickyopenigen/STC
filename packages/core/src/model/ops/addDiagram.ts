// Nodes must exist, tables included (D65): a new diagram has no stale nodes to keep.
import { uniqueId } from '../../ids/slug.js';
import { missingNodes } from './setLayout.js';
import { diagramIndex, taken, type ModelOpDef } from './util.js';

export const addDiagram: ModelOpDef<'addDiagram'> = {
  op: 'addDiagram',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('dgm', op.name, new Set(doc.diagrams.map((d) => d.id))) }),
  validate(doc, op) {
    const di = diagramIndex(doc, op.id!);
    return di >= 0 ? taken(`/diagrams/${di}`, op.id!) : missingNodes(doc, op.nodes ?? []);
  },
  apply: (doc, op) => ({ ...doc, diagrams: [...doc.diagrams, { id: op.id!, name: op.name, nodes: op.nodes ?? [], ...(op.tags ? { tags: op.tags } : {}) }] }),
  inverse: (_doc, op) => [{ op: 'removeDiagram', id: op.id! }],
};
