// The fields of the properties panel: labels and help. React-free, so view/problems.ts can name a field too.
import { objectParams as schemaObjectParams, relationshipParams as schemaRelationshipParams, type ParamMeta as SchemaParamMeta } from '@stc/schema/params';
import { LOGICAL_TYPES } from '../edit/ops.js';
import { GUIDE_TOPICS, type GuideTopic } from './guide.js';

/** A param's title and help, and its guide section when it has one. */
export type ParamMeta = SchemaParamMeta & { guide?: GuideTopic };

export type Options = readonly (readonly [value: string, label: string])[];
export type FieldKind = 'text' | 'longtext' | 'number' | 'scalar' | 'bool' | 'list' | 'json' | { options: Options };

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  /** Label of the empty choice in a select; empty unsets the field. */
  unsetLabel?: string;
  /** Goes in the collapsed Advanced section, which the Conceptual layer hides (#206). */
  advanced?: true;
  /** One line under the field explaining it. */
  help?: string;
  /** The guide section behind its "Learn more" link. */
  guide?: GuideTopic | undefined;
  /** A JSON field's worked example, shown as its placeholder (#119). */
  example?: unknown;
  /** A button under the field. */
  action?: { label: string; run(): void };
}

/** The surrogate key kinds, by stored strategy. Named for what the column holds: the load fills it, not STC or the database (D80). */
export const KEY_KINDS = { identity: 'Number', uuid: 'UUID', hash: 'Hash', none: 'None' } as const;

export const opts = (values: readonly string[]): { options: Options } => ({ options: values.map((v) => [v, v] as const) });

// SPEC §6 field lists. Expressions (D51), rules and distribution hints are edited as JSON.
export const objectFields = (supertypes: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'grain', label: 'Grain', kind: 'longtext', advanced: true },
  { key: 'volumeEstimate', label: 'Volume estimate', kind: 'number', advanced: true },
  {
    // physicalization.history (D68), which the panel reads and writes. The object's temporalPattern is only a note and is not shown (#256).
    key: 'history',
    label: 'Keep history',
    kind: { options: [['scd2', 'Keep every version (SCD2)']] },
    unsetLabel: 'No',
    advanced: true,
    help: '"Keep every version" stores a new row each time a record changes, instead of overwriting the old one. It adds columns for when each version started, when it ended and which one is current, and by default a surrogate key that tells the versions apart. Your load fills these columns.',
    guide: 'object.history',
  },
  { key: 'realizes', label: 'Implements (object IDs)', kind: 'list', advanced: true },
  {
    key: 'supertype',
    label: 'Is a kind of',
    kind: { options: supertypes },
    unsetLabel: 'Nothing (standalone)',
    help: "Makes this object a kind of another. It shares that object's key.",
    guide: 'object.supertype',
  },
  {
    key: 'rules',
    label: 'Rules (JSON)',
    kind: 'json',
    advanced: true,
    example: [{ name: 'Principal is positive', expr: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } } }],
  },
  {
    key: 'tags',
    label: 'Tags',
    kind: 'list',
    help: 'A diagram that only shows some tags shows this object when it has one of them. Separate tags with commas.',
    guide: 'object.tags',
  },
];

export const attributeFields = (vvls: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'logicalType', label: 'Type', kind: opts(LOGICAL_TYPES), required: true },
  { key: 'length', label: 'Length', kind: 'number' },
  { key: 'precision', label: 'Precision', kind: 'number' },
  { key: 'scale', label: 'Scale', kind: 'number' },
  { key: 'nullable', label: 'Nullable', kind: 'bool' },
  {
    key: 'keyRole',
    label: 'Key',
    kind: { options: [['primary', 'Primary (business key)'], ['alternate', 'Alternate']] },
    unsetLabel: '(none)',
    help: "Primary attributes together form the object's business key; foreign keys reference them unless the object has a surrogate key.",
    guide: 'attribute.keyRole',
  },
  { key: 'vvlRef', label: 'Code list', kind: { options: vvls }, unsetLabel: '(none)', guide: 'attribute.vvlRef' },
  { key: 'businessName', label: 'Business name', kind: 'text' },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'synonyms', label: 'Synonyms', kind: 'list' },
  { key: 'min', label: 'Min', kind: 'scalar' },
  { key: 'max', label: 'Max', kind: 'scalar' },
  { key: 'pattern', label: 'Pattern (regex)', kind: 'text' },
  { key: 'unique', label: 'Unique', kind: 'bool' },
  { key: 'default', label: 'Default', kind: 'scalar' },
  { key: 'distribution', label: 'Distribution hints (JSON)', kind: 'json', advanced: true, example: { nullRate: 0.05, cardinality: 1000 } },
  { key: 'applicableWhen', label: 'Applicable when (JSON)', kind: 'json', advanced: true, example: { op: 'eq', left: { attr: 'att_product_type' }, right: { value: 'MORTGAGE' } } },
  { key: 'derivation', label: 'Derivation (JSON)', kind: 'json', advanced: true, example: { op: 'gt', left: { attr: 'att_interest_rate' }, right: { value: 0 } } },
  { key: 'classification', label: 'Classification', kind: 'text' },
  { key: 'owner', label: 'Owner', kind: 'text' },
  { key: 'steward', label: 'Steward', kind: 'text' },
  { key: 'sourceLineage', label: 'Source lineage', kind: 'list' },
];

export const relationshipFields = (objects: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'from', label: 'From', kind: { options: objects }, required: true, help: 'The parent (the one side): its key is what the foreign key points at.' },
  { key: 'to', label: 'To', kind: { options: objects }, required: true, help: 'The child: it holds the foreign key column(s).' },
];

/** The Keys section's "Part of <child>'s key" (D75). */
export const identifyingHelp = (parent: string, child: string): string =>
  `Each ${child} is told apart within its ${parent}: ${parent}'s key becomes part of ${child}'s key. Turning it off keeps the columns and the foreign key.`;

/** Field key -> its label in this panel, for naming a field in plain words (rejected-change banner). */
export const FIELD_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  [...objectFields([]), ...attributeFields([]), ...relationshipFields([])].map((d) => [d.key, d.label.replace(/ \(.*\)$/, '')]),
);

/** Plain words for a pattern in the picker; the help tooltip keeps the technical names (#152). */
export const PATTERN_LABELS: Readonly<Record<string, string>> = {
  'subtype.rollup': 'Store kinds as: one table for all kinds',
  'subtype.split': 'Store kinds as: a table per kind',
};

type Help = string | readonly [help: string, fields: Record<string, string>];

/** The canvas's own help for each param (#207): the schema's descriptions are written for people reading the JSON. `of` and the param name give its guide topic. */
function withHelp<K extends string>(of: 'object' | 'relationship', meta: Record<K, SchemaParamMeta>, help: Record<K, Help>): Record<K, ParamMeta> {
  const one = (k: K, { title, fields }: SchemaParamMeta, h: Help): ParamMeta => {
    const [description, inner] = typeof h === 'string' ? [h, {}] : h;
    const topic = `${of}.${k}`;
    return { title, description, ...(topic in GUIDE_TOPICS ? { guide: topic as GuideTopic } : {}), ...(fields ? { fields: Object.fromEntries(Object.entries(fields).map(([f, m]) => [f, { title: m.title, description: inner[f] ?? '' }])) } : {}) };
  };
  return Object.fromEntries((Object.keys(meta) as K[]).map((k) => [k, one(k, meta[k], help[k])])) as Record<K, ParamMeta>;
}

const AUDIT_FIELDS = { name: 'Name of the extra column.', logicalType: 'Type of the extra column.' };

/** Object params: schema titles, own help. test/params.test.tsx checks that every one has help. */
export const objectParams = withHelp('object', schemaObjectParams, {
  tableName: 'A name for the table. Default: made from the object name.',
  partitionBy: 'Splits the table on disk by these attributes, which speeds up queries that filter on them. Default: not split.',
  clusterBy: 'Keeps rows with similar values of these attributes together, which speeds up queries that filter or join on them. Default: none.',
  tableProperties: ['Extra settings written into the table definition. Default: none.', { key: 'Name of the setting.', value: 'Value of the setting.' }],
  discriminatorColumn: 'The column that says which kind each row is. Default: the object name followed by _type.',
  columns: [
    "Sets an attribute's column name or type yourself. Default: both are made from the attribute.",
    { attr: 'The attribute whose column you want to change.', physicalName: 'Default: made from the attribute name.', physicalType: "The database's own type, for example DECIMAL(18,2). Default: chosen from the attribute's type." },
  ],
  surrogateKey: [
    'Adds a key column that other tables can point to. STC creates the column; your load fills it. Default: the model setting. If that is not set, only tables that keep history get one.',
    { strategy: 'What your load puts in the key column. None means no such column. If the object keeps history, a hash must cover the business key plus the version start, or its versions share a key.', name: 'Default: the object name followed by _sk.' },
  ],
  auditColumns: ['Extra columns for bookkeeping, such as a load time. Default: the model setting, or none.', AUDIT_FIELDS],
  scd2: [
    'Names of the columns that track each version of a row. Default: the model setting, or valid_from, valid_to and is_current.',
    { validFrom: 'When this version of the row started.', validTo: 'When this version of the row ended. Empty for the current version.', isCurrent: 'True for the current version of the row.' },
  ],
});

/** Relationship params: schema titles, own help. */
export const relationshipParams = withHelp('relationship', schemaRelationshipParams, {
  fkColumns: [
    'Names for the foreign key columns. Default: the name of the key column each one points to, or a name made from the relationship when another foreign key already uses that name for something else.',
    { end: 'Which object the column points to.', attr: 'The key attribute the column points to.', name: 'Name of the foreign key column.' },
  ],
  fkReferences: 'Which key of the parent the foreign key uses. Default: the model setting. If that is not set, the surrogate key when the parent has one, or else its business key.',
  tableName: 'A name for the table that links the two objects. Default: made from the relationship name.',
  auditColumns: ['Extra columns on the link table for bookkeeping, such as a load time. Default: the model setting, or none.', AUDIT_FIELDS],
});
