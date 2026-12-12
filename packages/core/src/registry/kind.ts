import { validateRegistry, type RegistryDoc } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind } from '../doc/kind.js';
import { registryRules } from './rules.js';

// shortcut: no ops yet; registry ops land in #9.
export const registryKind: DocumentKind<RegistryDoc, never> = {
  kind: 'registry',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateRegistry, v),
  sectionOrder: ['$schema', 'formatVersion', 'models', 'links'],
  collections: [
    { pointer: '/models', idKey: 'id', order: 'byId' },
    { pointer: '/links', idKey: 'id', order: 'byId' },
  ],
  normalize: (doc) => doc,
  ops: {},
  rules: registryRules,
};
