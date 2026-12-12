import { validateRegistry, type RegistryDoc, type RegistryOp } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind } from '../doc/kind.js';
import { registryOps } from './ops.js';

// shortcut: no rules yet; registry rules land in #10.
export const registryKind: DocumentKind<RegistryDoc, RegistryOp> = {
  kind: 'registry',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateRegistry, v),
  sectionOrder: ['$schema', 'formatVersion', 'models', 'links'],
  collections: [
    { pointer: '/models', idKey: 'id', order: 'byId' },
    { pointer: '/links', idKey: 'id', order: 'byId' },
  ],
  normalize: (doc) => doc,
  ops: registryOps,
  rules: [],
};
