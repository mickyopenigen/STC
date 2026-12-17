import { validateOntology, type OntologyDoc } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind } from '../doc/kind.js';

const SECTIONS = ['concepts', 'properties', 'relations', 'terms', 'synonyms', 'metrics', 'rules', 'joinPaths', 'examples'] as const;

/**
 * The ontology file format: schema, canonical serialization and merge collections. It has no ops; the full
 * kind (ops and rules) is `ontologyKind` in @stc/noosphere, which builds on this one. Core keeps the format so
 * `stc validate` and `mergeText` work without depending on noosphere.
 */
export const ontologyBaseKind: DocumentKind<OntologyDoc, never> = {
  kind: 'ontology',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateOntology, v),
  sectionOrder: ['$schema', 'formatVersion', ...SECTIONS],
  collections: SECTIONS.map((s) => ({ pointer: `/${s}`, idKey: 'id', order: 'byId' as const })),
  // Sections are optional: an empty one is dropped, so removing the last assertion inverts an add exactly.
  normalize: (doc) => (SECTIONS.some((s) => doc[s]?.length === 0) ? (Object.fromEntries(Object.entries(doc).filter(([, v]) => !(Array.isArray(v) && v.length === 0))) as OntologyDoc) : doc),
  ops: {},
  rules: [],
};
