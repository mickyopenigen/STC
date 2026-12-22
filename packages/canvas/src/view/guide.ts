// The one map from places in the product to user guide sections (docs/guide). A host decides how to open one, so this
// file knows pages and headings, not VS Code or URLs. test/guide.test.tsx checks that every section exists.
import type { Diagnostic } from '@stc/core';

/** Panel section or field -> `page#heading` under docs/guide. Only where the guide says more than the help text does. */
export const GUIDE_TOPICS = {
  'object.history': 'concepts/history.md',
  'object.supertype': 'concepts/kinds.md',
  'object.tags': 'concepts/diagrams.md#show-part-of-a-model',
  'object.pattern': 'concepts/kinds.md#one-table-or-several',
  'object.tableName': 'how-to/rename.md#pin-a-name',
  'object.columns': 'how-to/rename.md#pin-a-name',
  'object.surrogateKey': 'concepts/keys.md#surrogate-key',
  'object.discriminatorColumn': 'how-to/model-kinds.md#one-table-for-all-kinds',
  'attribute.keyRole': 'concepts/keys.md#business-key',
  'attribute.vvlRef': 'concepts/code-lists.md',
  'relationship.keys': 'concepts/relationships.md#which-table-holds-the-foreign-key',
  'relationship.identifying': 'concepts/relationships.md#part-of-the-childs-key',
  'relationship.fkReferences': 'concepts/keys.md#which-key-does-a-foreign-key-use',
  'relationship.tableName': 'concepts/relationships.md#many-to-many',
} as const;

/** What a "Learn more" link is about: a place in the panel, or a problem code. */
export type GuideTopic = keyof typeof GUIDE_TOPICS | Diagnostic['code'];

/** The topic's `page#heading` under docs/guide. A host that gets the topic from outside checks it first (isGuideTopic). */
export const guidePage = (topic: GuideTopic): string =>
  topic in GUIDE_TOPICS ? GUIDE_TOPICS[topic as keyof typeof GUIDE_TOPICS] : `reference/problem-codes.md#${topic.toLowerCase()}`;

/** True only for the topics above and the given problem codes (core's CODES), so never for a path or a URL. */
export const isGuideTopic = (topic: unknown, codes: object): topic is GuideTopic =>
  typeof topic === 'string' && (Object.hasOwn(GUIDE_TOPICS, topic) || Object.hasOwn(codes, topic));
