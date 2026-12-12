import { validateModel, type ModelDoc, type ModelOp } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind } from '../doc/kind.js';
import { checkPhysical } from '../physicalize/engine.js';
import { modelRules } from './rules.js';
import { modelOps } from './ops/index.js';

const DEFAULT_GRID = 20;

export const modelKind: DocumentKind<ModelDoc, ModelOp> = {
  kind: 'model',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateModel, v),
  sectionOrder: ['$schema', 'formatVersion', 'model', 'settings', 'imports', 'vvls', 'objects', 'relationships', 'physical', 'diagrams'],
  collections: [
    { pointer: '/imports', idKey: 'model', order: 'byId' },
    { pointer: '/vvls', idKey: 'id', order: 'byId' },
    { pointer: '/vvls/*/values', idKey: 'code', order: 'preserve' }, // author order (D50)
    { pointer: '/objects', idKey: 'id', order: 'byId' },
    { pointer: '/objects/*/attributes', idKey: 'id', order: 'preserve' },
    { pointer: '/relationships', idKey: 'id', order: 'byId' },
    { pointer: '/physical', idKey: 'id', order: 'byId' },
    { pointer: '/physical/*/columns', idKey: 'id', order: 'preserve' },
    { pointer: '/diagrams', idKey: 'id', order: 'byId' },
    { pointer: '/diagrams/*/nodes', idKey: 'ref', order: 'byId' },
  ],
  normalize(doc) {
    const grid = doc.settings.layout?.grid ?? DEFAULT_GRID;
    const snap = (n: number): number => Math.round(n / grid) * grid + 0; // + 0 turns -0 into 0
    return {
      ...doc,
      imports: doc.imports.map((i) => ({ ...i, vvls: [...i.vvls].sort() })),
      objects: doc.objects.map((o) => ({ ...o, layers: [...o.layers].sort() as typeof o.layers })),
      diagrams: doc.diagrams.map((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, x: snap(n.x), y: snap(n.y) })) })),
    };
  },
  ops: modelOps,
  // Physical checks never block apply (Decision 4).
  rules: [...modelRules, { gates: ['validate', 'check'], check: (doc, ctx) => checkPhysical(doc, ctx, modelKind) }],
};
