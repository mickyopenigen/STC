import { validateOntology, type OntologyDoc } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind } from '../doc/kind.js';

// P0 stub: accepts an empty Noosphere file. The real ontology kind lives in packages/noosphere (P2).
export const ontologyStubKind: DocumentKind<OntologyDoc, never> = {
  kind: 'ontology',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateOntology, v),
  sectionOrder: ['$schema', 'formatVersion'],
  collections: [],
  normalize: (doc) => doc,
  ops: {},
  rules: [],
};
