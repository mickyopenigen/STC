// Properties and physicalization side panel for the selected object, attribute or relationship. It reads
// the model from props and emits one op batch per commit; it never changes the model itself.
import { useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { fkMappings, rootOf, type FkMapping } from '@stc/core/query';
import type { Layer, LogicalType, ModelDoc, ModelObject, ModelOpBatch, ObjectPhysicalization, Relationship, RelationshipPhysicalization } from '@stc/schema';
import { objectParams, relationshipParams, type ParamMeta } from '@stc/schema/params';
import type { Diagnostic } from '@stc/core';
import * as edit from '../edit/ops.js';
import { holderText, objectName, pairLine, pairText } from '../view/keys.js';
import { modelTags, type ViewLayer } from '../view/graph.js';
import { plainText } from '../view/problems.js';
import { AddRelationship } from './AddRelationship.js';
import type { Selection } from './context.js';
import { SentenceEditor } from './SentenceEditor.js';

type Options = readonly (readonly [value: string, label: string])[];
type FieldKind = 'text' | 'longtext' | 'number' | 'scalar' | 'bool' | 'list' | 'json' | { options: Options };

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
  /** A JSON field's worked example, shown as its placeholder (#119). */
  example?: unknown;
}

const opts = (values: readonly string[]): { options: Options } => ({ options: values.map((v) => [v, v] as const) });

// SPEC §6 field lists. Expressions (D51), rules and distribution hints are edited as JSON.
const objectFields = (supertypes: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'grain', label: 'Grain', kind: 'longtext', advanced: true },
  { key: 'volumeEstimate', label: 'Volume estimate', kind: 'number', advanced: true },
  {
    key: 'temporalPattern',
    label: 'Keep history',
    kind: { options: [['scd2', 'Keep every version (SCD2)'], ['snapshot', 'Snapshot'], ['event', 'Event log']] },
    unsetLabel: 'Overwrite (not set)',
    advanced: true,
    // Nothing generated reads it; physicalization.history (D68) is what adds the version columns.
    help: 'A note for readers of the model; it changes no tables. To store every version in the table, set History under Physicalization.',
  },
  { key: 'realizes', label: 'Implements (object IDs)', kind: 'list', advanced: true },
  {
    key: 'supertype',
    label: 'Is a kind of',
    kind: { options: supertypes },
    unsetLabel: 'Nothing (standalone)',
    help: "Makes this object a kind of another. It shares that object's key and is stored according to that object's 'Store kinds as' setting.",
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
  },
];

const attributeFields = (vvls: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'logicalType', label: 'Type', kind: opts(edit.LOGICAL_TYPES), required: true },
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
  },
  { key: 'vvlRef', label: 'Code list', kind: { options: vvls }, unsetLabel: '(none)' },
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

const relationshipFields = (objects: Options): FieldDef[] => [
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'from', label: 'From', kind: { options: objects }, required: true, help: 'The parent (the one side): its key is what the foreign key points at.' },
  { key: 'to', label: 'To', kind: { options: objects }, required: true, help: 'The child: it holds the foreign key column(s).' },
];

// Worked examples use the retail-lending Loan's ids (test/edit.test.tsx applies each one with core).
const OBJECT_PARAMS_EXAMPLE = { partitionBy: ['att_maturity_date'], columns: [{ attr: 'att_loan_id', physicalName: 'loan_no' }] };
const RELATIONSHIP_PARAMS_EXAMPLE = { fkReferences: 'businessKey' };

/** Field key -> its label in this panel, for naming a field in plain words (rejected-change banner). */
export const FIELD_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  [...objectFields([]), ...attributeFields([]), ...relationshipFields([])].map((d) => [d.key, d.label.replace(/ \(.*\)$/, '')]),
);

/** The keys shown in the Advanced section. */
const ADVANCED_KEYS: ReadonlySet<string> = new Set(['physicalization', ...[...objectFields([]), ...attributeFields([])].filter((d) => d.advanced).map((d) => d.key)]);

/** Length applies only to string, precision and scale only to decimal (model schema); other types hide them. */
const appliesTo = (key: string, t: LogicalType) => (key === 'length' ? t === 'string' : key === 'precision' || key === 'scale' ? t === 'decimal' : true);

function format(kind: FieldKind, v: unknown): string {
  if (v === undefined) return '';
  if (kind === 'list') return (v as string[]).join(', ');
  if (kind === 'json') return JSON.stringify(v, null, 2);
  return String(v);
}

/** Text from an input to a field value; undefined means unset. */
export function parseField(kind: FieldKind, text: string): { value: unknown } | { error: string } {
  const t = text.trim();
  if (t === '') return { value: undefined };
  const num = Number(t);
  switch (kind) {
    case 'number':
      return Number.isFinite(num) ? { value: num } : { error: 'Enter a number.' };
    case 'scalar':
      return { value: t === 'true' ? true : t === 'false' ? false : Number.isFinite(num) ? num : t };
    case 'bool':
      return { value: t === 'true' };
    case 'list':
      // Deduped: tags must be unique (core rejects duplicates), and a repeated synonym or ref says nothing more.
      return { value: [...new Set(t.split(',').map((s) => s.trim()).filter(Boolean))] };
    case 'json':
      try {
        return { value: JSON.parse(t) as unknown };
      } catch {
        return { error: 'Enter valid JSON.' };
      }
    default:
      return { value: t };
  }
}

/** One labelled field. Selects commit on change; text commits on blur or Enter, and only when the value changed. */
export function Field({ def, value, onCommit }: { def: FieldDef; value: unknown; onCommit(value: unknown): void }) {
  const id = useId();
  const helpId = `${id}-help`;
  const [error, setError] = useState<string | null>(null);
  const shown = format(def.kind, value);
  const commit = (text: string) => {
    const r = parseField(def.kind, text);
    if ('error' in r) return setError(r.error);
    if (r.value === undefined && def.required) return setError(`${def.label} is required.`);
    setError(null);
    if (JSON.stringify(r.value) !== JSON.stringify(value)) onCommit(r.value);
  };
  let input;
  if (def.kind === 'bool' || typeof def.kind === 'object') {
    const options: Options = def.kind === 'bool' ? [['true', 'Yes'], ['false', 'No']] : def.kind.options;
    input = (
      <select id={id} aria-describedby={def.help && helpId} value={shown} onChange={(e) => commit(e.target.value)}>
        {!def.required && <option value="">{def.unsetLabel ?? '(not set)'}</option>}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
        {shown && !options.some(([v]) => v === shown) && <option value={shown}>{shown}</option>}
      </select>
    );
  } else if (def.kind === 'json') {
    const placeholder = def.example === undefined ? undefined : `e.g. ${JSON.stringify(def.example)}`;
    input = <textarea id={id} key={shown} className="stc-json" defaultValue={shown} rows={3} placeholder={placeholder} onBlur={(e) => commit(e.target.value)} />;
  } else if (def.kind === 'longtext') {
    // Enter commits like a one-line field; Shift+Enter starts a new line.
    input = (
      <textarea
        id={id}
        key={shown}
        className="stc-longtext"
        defaultValue={shown}
        rows={1}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey) return;
          e.preventDefault();
          e.currentTarget.blur();
        }}
      />
    );
  } else {
    input = (
      <input
        id={id}
        key={shown}
        defaultValue={shown}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          // Committing may open the rename question and focus its button; this Enter must not press it.
          e.preventDefault();
          e.currentTarget.blur();
        }}
      />
    );
  }
  return (
    <div className="stc-field">
      <span>
        <label htmlFor={id}>{def.label}</label>
        {def.help && <Tip text={def.help} />}
      </span>
      {input}
      {def.help && (
        <div id={helpId} className="stc-muted">
          {def.help}
        </div>
      )}
      {error && (
        <div className="stc-field-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

function Fields({ defs, values, onCommit }: { defs: FieldDef[]; values: object; onCommit(key: string, value: unknown): void }) {
  return (
    <>
      {defs.map((d) => (
        <Field key={d.key} def={d} value={(values as Record<string, unknown>)[d.key]} onCommit={(v) => onCommit(d.key, v)} />
      ))}
    </>
  );
}

/**
 * Local objects that `id` may name as supertype: not itself, nor one whose supertype chain already reaches it
 * (that would be a cycle). Core's SUPERTYPE_INVALID still has the final say.
 */
function supertypeOptions(doc: ModelDoc, id: string): Options {
  const byId = new Map(doc.objects.map((o) => [o.id, o]));
  const reaches = (from: string | undefined): boolean => {
    for (const seen = new Set<string>(); from !== undefined && !seen.has(from); from = byId.get(from)?.supertype) {
      if (from === id) return true;
      seen.add(from);
    }
    return false;
  };
  return doc.objects.filter((o) => !reaches(o.id)).map((o) => [o.id, o.name] as const);
}

/** Plain words for a pattern in the picker; the help tooltip keeps the technical names (#152). */
const PATTERN_LABELS: Readonly<Record<string, string>> = {
  'subtype.rollup': 'Store kinds as: one table for all kinds',
  'subtype.split': 'Store kinds as: a table per kind',
};
const KINDS_HELP = "How this object and its kinds become tables: one table for all kinds (subtype.rollup), or a table per kind (subtype.split).";
const storedAs = (pattern: string) => (pattern === 'subtype.rollup' ? 'one table for all kinds' : 'a table per kind');
/** History on (D68, #160). */
const hasHistory = (p: ObjectPhysicalization | undefined): boolean => p?.history === 'scd2';

/** Pattern, a form for its params (#150) and the same params as JSON. Objects need a pattern; a relationship with neither uses the default (D61). */
function PhysicalizationEditor({
  target,
  value,
  patterns,
  patternRequired,
  fixedPattern,
  example,
  emit,
  form,
  children,
}: {
  target: string;
  value: ObjectPhysicalization | RelationshipPhysicalization | undefined;
  patterns: readonly string[];
  patternRequired: boolean;
  /** Hides the picker and edits params under this pattern when none is set (a kind, #152). */
  fixedPattern?: string;
  example: unknown;
  emit(ops: ModelOpBatch): void;
  /** The params form; `setParams(undefined)` unsets params. */
  form(setParams: (params: Params | undefined) => void): ReactNode;
  /** Pattern-specific notes, shown under the pattern. */
  children?: ReactNode;
}) {
  const pattern = value?.pattern ?? fixedPattern;
  const set = (p: unknown, params: unknown) => {
    // history (D68) rides along with any pattern or params edit.
    const keep = value && 'history' in value && value.history ? { history: value.history } : {};
    const next = { ...keep, ...(p !== undefined ? { pattern: p } : {}), ...(params !== undefined ? { params } : {}) };
    const empty = patternRequired ? p === undefined : !Object.keys(next).length;
    emit(edit.setPhysicalization(target, empty ? null : (next as ObjectPhysicalization)));
  };
  return (
    <section className="stc-panel-section" aria-label="Physicalization">
      <h3>Physicalization</h3>
      {!fixedPattern && (
        <Field
          def={{
            key: 'pattern',
            label: 'Pattern',
            kind: { options: patterns.map((p) => [p, PATTERN_LABELS[p] ?? p] as const) },
            unsetLabel: patternRequired ? '(none)' : 'default (bridge for M:N, FK otherwise)',
            help: patterns.some((p) => p in PATTERN_LABELS) ? KINDS_HELP : undefined,
          }}
          value={pattern}
          onCommit={(p) => set(p, value?.params)}
        />
      )}
      {children}
      {(pattern !== undefined || !patternRequired) && (
        <>
          {form((params) => set(pattern, params))}
          <details className="stc-field">
            <summary>Advanced (JSON)</summary>
            <Field
              def={{ key: 'params', label: 'Parameters (JSON)', kind: 'json', example, help: 'The same parameters as raw JSON, for anything the fields above cannot express. Empty means all defaults.' }}
              value={value?.params}
              onCommit={(params) => set(pattern, params)}
            />
          </details>
        </>
      )}
    </section>
  );
}

// ── Physicalization params form (#150): one control per param, labelled and explained by the schema metadata ──

type Params = Record<string, unknown>;
const DEFAULT = 'Default (model setting)';

/** `o` with `key` set to `v`, or without it when `v` is undefined. */
function put(o: object | undefined, key: string, v: unknown): Params {
  const next: Params = { ...o };
  if (v === undefined) delete next[key];
  else next[key] = v;
  return next;
}
const orUnset = (o: Params): Params | undefined => (Object.keys(o).length ? o : undefined);
/** A sub-field's control, labelled and explained by its metadata. */
const sub = (m: ParamMeta, key: string, kind: FieldKind, extra?: Partial<FieldDef>): FieldDef => ({ key, label: m.fields![key]!.title, kind, help: m.fields![key]!.description, ...extra });

/** A "?" whose tooltip repeats the help; screen readers get the help through aria-describedby instead. */
const Tip = ({ text }: { text: string }) => (
  <span className="stc-tip" title={text} aria-hidden="true">
    ?
  </span>
);

/** A value the pattern does not use: kept visible (never dropped silently) with core's PHYS_PARAM_IGNORED warning. */
const Ignored = ({ m }: { m: ParamMeta }) => (
  <p className="stc-field-warning">
    {m.title} does not apply here, so it is ignored (warning PHYS_PARAM_IGNORED). Clear it, or change the pattern.
  </p>
);

/** A param made of several controls. */
function Group({ m, ignored, children }: { m: ParamMeta; ignored: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <fieldset className="stc-field" aria-describedby={id}>
      <legend>
        {m.title} <Tip text={m.description} />
      </legend>
      <div id={id} className="stc-muted">
        {m.description}
      </div>
      {children}
      {ignored && <Ignored m={m} />}
    </fieldset>
  );
}

/** A list param: one row of controls per item, and a new row that is added once its required controls are filled. */
function RecordList({ m, cols, rows, ignored, onChange }: { m: ParamMeta; cols: FieldDef[]; rows: Params[] | undefined; ignored: boolean; onChange(rows: Params[] | undefined): void }) {
  const [draft, setDraft] = useState<Params>({});
  const list = rows ?? [];
  const optional = cols.filter((c) => !c.required);
  // Complete: every required control set, plus one optional one when there are any (a lone `attr` overrides nothing).
  const complete = (d: Params) => cols.every((c) => !c.required || d[c.key] !== undefined) && (!optional.length || optional.some((c) => d[c.key] !== undefined));
  const addTo = (k: string, v: unknown) => {
    const d = put(draft, k, v);
    if (!complete(d)) return setDraft(d);
    setDraft({});
    onChange([...list, d]);
  };
  return (
    <Group m={m} ignored={ignored}>
      {list.map((row, i) => (
        <div key={i} className="stc-param-row">
          {cols.map((c) => (
            <Field key={c.key} def={{ ...c, label: `${m.title}, row ${i + 1}: ${c.label}`, help: undefined }} value={row[c.key]} onCommit={(v) => onChange(list.map((r, j) => (j === i ? put(r, c.key, v) : r)))} />
          ))}
          <button
            type="button"
            aria-label={`Remove ${m.title} row ${i + 1}`}
            onClick={() => {
              const rest = list.filter((_, j) => j !== i);
              onChange(rest.length ? rest : undefined);
            }}
          >
            Remove row {i + 1}
          </button>
        </div>
      ))}
      <div className="stc-param-row">
        {cols.map((c) => (
          <Field key={c.key} def={{ ...c, label: `${m.title}, new row: ${c.label}`, required: false, unsetLabel: '(choose)' }} value={draft[c.key]} onCommit={(v) => addTo(c.key, v)} />
        ))}
      </div>
    </Group>
  );
}

/** Checkboxes over the object's attributes; ticking appends, so an existing order is kept. */
function AttributePicker({ m, object, value, ignored, onChange }: { m: ParamMeta; object: ModelObject; value: string[] | undefined; ignored: boolean; onChange(v: string[] | undefined): void }) {
  return (
    <Group m={m} ignored={ignored}>
      {object.attributes.map((a) => (
        <label key={a.id}>
          <input
            type="checkbox"
            checked={value?.includes(a.id) ?? false}
            onChange={(e) => {
              const next = e.target.checked ? [...(value ?? []), a.id] : (value ?? []).filter((x) => x !== a.id);
              onChange(next.length ? next : undefined);
            }}
          />{' '}
          {a.name}
        </label>
      ))}
    </Group>
  );
}

/**
 * Object params. Only those the pattern uses are offered (the rest would draw PHYS_PARAM_IGNORED); one that is set
 * anyway stays shown with that warning. `via`: the supertype's subtype.* pattern that realizes this object, if any.
 */
function ObjectParamsForm({ object, via, onChange }: { object: ModelObject; via: string | undefined; onChange(p: Params | undefined): void }) {
  const pattern = object.physicalization?.pattern ?? '1:1';
  const params = (object.physicalization?.params ?? {}) as Params;
  // Mirrors core's PHYS_PARAM_IGNORED checks (one-to-one.ts, subtype.ts); test/params.test.tsx checks them against core.
  const uses = (k: string) =>
    via === 'subtype.rollup' ? k === 'columns' : k === 'scd2' ? object.physicalization?.history === 'scd2' : k === 'discriminatorColumn' ? pattern === 'subtype.rollup' : k !== 'surrogateKey' || via !== 'subtype.split';
  const show = (k: string) => uses(k) || params[k] !== undefined;
  const set = (k: string) => (v: unknown) => onChange(orUnset(put(params, k, v)));
  const m = objectParams;
  const sk = params.surrogateKey as { strategy: string; name?: string } | undefined;
  const attrs: Options = object.attributes.map((a) => [a.id, a.name] as const);
  return (
    <>
      {show('tableName') && (
        <>
          <Field def={{ key: 'tableName', label: m.tableName.title, kind: 'text', help: m.tableName.description }} value={params.tableName} onCommit={set('tableName')} />
          {!uses('tableName') && <Ignored m={m.tableName} />}
        </>
      )}
      {show('surrogateKey') && (
        <Group m={m.surrogateKey} ignored={!uses('surrogateKey')}>
          <Field
            def={sub(m.surrogateKey, 'strategy', { options: [['identity', 'Generated number (identity)'], ['uuid', 'UUID'], ['none', 'None']] }, { unsetLabel: DEFAULT })}
            value={sk?.strategy}
            onCommit={(v) => set('surrogateKey')(v === undefined ? undefined : { ...sk, strategy: v })}
          />
          {sk && sk.strategy !== 'none' && <Field def={sub(m.surrogateKey, 'name', 'text')} value={sk.name} onCommit={(v) => set('surrogateKey')(put(sk, 'name', v))} />}
        </Group>
      )}
      {show('scd2') && (
        <Group m={m.scd2} ignored={!uses('scd2')}>
          {['validFrom', 'validTo', 'isCurrent'].map((f) => (
            <Field key={f} def={sub(m.scd2, f, 'text')} value={(params.scd2 as Params | undefined)?.[f]} onCommit={(v) => set('scd2')(orUnset(put(params.scd2 as Params, f, v)))} />
          ))}
        </Group>
      )}
      {show('discriminatorColumn') && (
        <>
          <Field def={{ key: 'discriminatorColumn', label: m.discriminatorColumn.title, kind: 'text', help: m.discriminatorColumn.description }} value={params.discriminatorColumn} onCommit={set('discriminatorColumn')} />
          {!uses('discriminatorColumn') && <Ignored m={m.discriminatorColumn} />}
        </>
      )}
      {show('columns') && (
        <RecordList
          m={m.columns}
          cols={[sub(m.columns, 'attr', { options: attrs }, { required: true }), sub(m.columns, 'physicalName', 'text'), sub(m.columns, 'physicalType', 'text')]}
          rows={params.columns as Params[] | undefined}
          ignored={!uses('columns')}
          onChange={set('columns')}
        />
      )}
      {show('auditColumns') && (
        <RecordList
          m={m.auditColumns}
          cols={[sub(m.auditColumns, 'name', 'text', { required: true }), sub(m.auditColumns, 'logicalType', opts(edit.LOGICAL_TYPES), { required: true })]}
          rows={params.auditColumns as Params[] | undefined}
          ignored={!uses('auditColumns')}
          onChange={set('auditColumns')}
        />
      )}
      {(['partitionBy', 'clusterBy'] as const).map(
        (k) => show(k) && <AttributePicker key={k} m={m[k]} object={object} value={params[k] as string[] | undefined} ignored={!uses(k)} onChange={set(k)} />,
      )}
      {show('tableProperties') && (
        <RecordList
          m={m.tableProperties}
          cols={[sub(m.tableProperties, 'key', 'text', { required: true }), sub(m.tableProperties, 'value', 'text', { required: true })]}
          rows={params.tableProperties as Params[] | undefined}
          ignored={!uses('tableProperties')}
          onChange={set('tableProperties')}
        />
      )}
    </>
  );
}

/** Relationship params; the FK choice previews its columns from `fk` (fkMappings, #145). */
function RelationshipParamsForm({ rel, fk, onChange }: { rel: Relationship; fk: FkMapping | undefined; onChange(p: Params | undefined): void }) {
  const params = (rel.physicalization?.params ?? {}) as Params;
  const bridged = rel.physicalization?.pattern === 'bridge' || rel.cardinality === 'M:N';
  const uses = (k: string) => (k === 'tableName' || k === 'auditColumns' ? bridged : true);
  const show = (k: string) => uses(k) || params[k] !== undefined;
  const set = (k: string) => (v: unknown) => onChange(orUnset(put(params, k, v)));
  const m = relationshipParams;
  const pins = (params.fkColumns ?? []) as { end: string; attr?: string; name: string }[];
  // shortcut: matches pins by plain attr id, not a model-qualified one; such a pin still shows in Advanced (JSON).
  const pinOf = (end: string, attr: string | undefined) => (q: (typeof pins)[number]) => q.end === end && q.attr === attr;
  const pinName = (end: string, attr: string | undefined, name: unknown) => {
    const next = pins.filter((q) => !pinOf(end, attr)(q));
    const i = pins.findIndex(pinOf(end, attr));
    if (name !== undefined) next.splice(i < 0 ? next.length : i, 0, { end, ...(attr !== undefined ? { attr } : {}), name: name as string });
    set('fkColumns')(next.length ? next : undefined);
  };
  const lines = fk?.ends.flatMap((e) => e.pairs.map((p) => pairText(fk.table, p.column, e.table, p.references.column))) ?? [];
  return (
    <>
      <Field
        def={{
          key: 'fkReferences',
          label: m.fkReferences.title,
          kind: { options: [['surrogateKey', 'Surrogate key'], ['businessKey', 'Business key (join with date filters on versioned tables)']] },
          unsetLabel: DEFAULT,
          help: m.fkReferences.description,
        }}
        value={params.fkReferences}
        onCommit={set('fkReferences')}
      />
      {lines.length > 0 && <p className="stc-muted">Result: {lines.join('; ')}</p>}
      {fk && (
        <Group m={m.fkColumns} ignored={false}>
          {fk.ends.flatMap((e) =>
            e.pairs.map((p) => {
              const attr = p.key.kind === 'businessKey' ? p.key.attr : undefined;
              return (
                <Field
                  key={`${e.end}-${p.references.column}`}
                  def={{ key: 'name', label: `Column referencing ${e.table}.${p.references.column}`, kind: 'text' }}
                  value={pins.find(pinOf(e.end, attr))?.name}
                  onCommit={(v) => pinName(e.end, attr, v)}
                />
              );
            }),
          )}
        </Group>
      )}
      {show('tableName') && (
        <>
          <Field def={{ key: 'tableName', label: m.tableName.title, kind: 'text', help: m.tableName.description }} value={params.tableName} onCommit={set('tableName')} />
          {!uses('tableName') && <Ignored m={m.tableName} />}
        </>
      )}
      {show('auditColumns') && (
        <RecordList
          m={m.auditColumns}
          cols={[sub(m.auditColumns, 'name', 'text', { required: true }), sub(m.auditColumns, 'logicalType', opts(edit.LOGICAL_TYPES), { required: true })]}
          rows={params.auditColumns as Params[] | undefined}
          ignored={!uses('auditColumns')}
          onChange={set('auditColumns')}
        />
      )}
    </>
  );
}

/** How the relationship becomes FK columns (#145): who holds the FK, each column pair, and a direction swap. */
function KeysSection({ doc, rel, fk, select, emit }: { doc: ModelDoc; rel: Relationship; fk: FkMapping | undefined; select(s: Selection): void; emit(ops: ModelOpBatch): void }) {
  const parent = doc.objects.find((o) => o.id === rel.from);
  return (
    <section className="stc-panel-section" aria-label="Keys">
      <h3>Keys</h3>
      <p>{holderText(doc, rel, fk)}</p>
      {fk && (
        <ul className="stc-panel-list stc-keys">
          {fk.ends.flatMap((e) =>
            e.pairs.map((p) => (
              <li key={`${e.end}-${p.column}`}>
                <span>
                  <code>{pairLine(doc, fk, e, p)}</code>
                  <span className="stc-muted">{p.nullable ? ', can be empty' : ', always set'}</span>
                </span>
              </li>
            )),
          )}
        </ul>
      )}
      {parent && (
        <button type="button" className="stc-link" onClick={() => select({ kind: 'object', id: parent.id })}>
          Change {parent.name}&apos;s key or surrogate key
        </button>
      )}{' '}
      <SwapButton doc={doc} rel={rel} onSwap={() => emit(edit.swapDirection(rel))} />
    </section>
  );
}

/** Swap direction with when to use it, or why it is off. */
export function SwapButton({ doc, rel, onSwap }: { doc: ModelDoc; rel: Relationship; onSwap(): void }) {
  const noteId = useId();
  const declarers = edit.fkDeclarers(doc, rel.id);
  const note = declarers.length
    ? `Swap direction is off while ${declarers.map((a) => a.name).join(', ')} ${declarers.length === 1 ? 'is' : 'are'} declared as this relationship's FK column. Clear that first.`
    : rel.cardinality === '1:N' && rel.from !== rel.to
      ? `Swap if each ${objectName(doc, rel.to)} has many ${objectName(doc, rel.from)}.`
      : undefined;
  return (
    <>
      <button type="button" disabled={declarers.length > 0} aria-describedby={note && noteId} onClick={onSwap}>
        Swap direction
      </button>
      {note && (
        <p id={noteId} className="stc-muted">
          {note}
        </p>
      )}
    </>
  );
}

/** Under the Tags field: the model's other tags as one-click adds, and a tag outside the model's tag list (TAG_UNDECLARED) in plain words. */
function TagSuggestions({ doc, object, diagnostics, onAdd }: { doc: ModelDoc; object: ModelObject; diagnostics: readonly Diagnostic[]; onAdd(tag: string): void }) {
  const more = modelTags(doc).filter((t) => !object.tags?.includes(t));
  return (
    <>
      {more.length > 0 && (
        <div className="stc-field stc-tag-suggestions" role="group" aria-label="Add a tag used in this model">
          <span className="stc-muted">Add a tag:</span>{' '}
          {more.map((t) => (
            <button key={t} type="button" className="stc-chip" aria-label={`Add tag ${t}`} onClick={() => onAdd(t)}>
              + {t}
            </button>
          ))}
        </div>
      )}
      {diagnostics
        .filter((d) => d.code === 'TAG_UNDECLARED' && d.objectId === object.id)
        .map((d) => (
          <p key={d.path} className="stc-field-warning" role="note">
            {plainText(doc, d) ?? d.message}
          </p>
        ))}
    </>
  );
}

/** Unset, or 1:1 when params or history must stay (core's own quick fix sets 1:1). */
const toOneToOne = (id: string, phys: ObjectPhysicalization): ModelOpBatch =>
  edit.setPhysicalization(id, Object.keys(phys).length > 1 ? { ...phys, pattern: '1:1' } : null);

/** Where the shown element sits, e.g. "Loan > attribute Due date"; the object's name goes back to it. */
function Breadcrumb({ object, kind, name, select }: { object: ModelObject; kind: string; name: string; select(s: Selection): void }) {
  return (
    <nav className="stc-crumbs" aria-label="Breadcrumb">
      <button type="button" className="stc-link" aria-label={`Back to ${object.name}`} title={`Back to ${object.name}`} onClick={() => select({ kind: 'object', id: object.id })}>
        {object.name}
      </button>{' '}
      <span aria-hidden="true">&gt;</span> {kind} {name}
    </nav>
  );
}

/** Name and type of a new attribute. Its draft is its own, so it never carries over to another object. */
function AddAttributeForm({ onAdd }: { onAdd(name: string, type: LogicalType, size?: { precision: number; scale: number }): void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<LogicalType>('string');
  const [precision, setPrecision] = useState(String(edit.DECIMAL_DEFAULT.precision));
  const [scale, setScale] = useState(String(edit.DECIMAL_DEFAULT.scale));
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    // Bad numbers go through as-is: core rejects them and the banner names the field.
    onAdd(name.trim(), type, type === 'decimal' ? { precision: Number(precision), scale: Number(scale) } : undefined);
    setName('');
  };
  return (
    <form className="stc-inline-form stc-add-attribute" onSubmit={add}>
      <input aria-label="New attribute name" placeholder="Attribute name" value={name} onChange={(e) => setName(e.target.value)} />
      <select aria-label="New attribute type" value={type} onChange={(e) => setType(e.target.value as LogicalType)}>
        {edit.LOGICAL_TYPES.map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      {type === 'decimal' && (
        <>
          <input aria-label="New attribute precision" type="number" min={1} value={precision} onChange={(e) => setPrecision(e.target.value)} />
          <input aria-label="New attribute scale" type="number" min={0} value={scale} onChange={(e) => setScale(e.target.value)} />
        </>
      )}
      <button type="submit">Add attribute</button>
    </form>
  );
}

export interface PropertiesPanelProps {
  doc: ModelDoc;
  selection: Selection;
  select(s: Selection): void;
  emit(ops: ModelOpBatch): void;
  /** The model's current diagnostics: warnings the panel offers a fix for, and ones about a control, shown next to it. */
  diagnostics?: readonly Diagnostic[];
  /** The layer on screen: Conceptual hides the Advanced section. */
  layer?: ViewLayer;
}

export function PropertiesPanel({ doc, selection, select, emit, diagnostics = [], layer }: PropertiesPanelProps) {
  // Whether Advanced is open; kept from object to object while the panel is open.
  const [advanced, setAdvanced] = useState(false);
  /**
   * What the last "Is a kind of" gesture did to the other object, shown while this object stays selected.
   * With `split`, only once the model shows that object on a subtype.* pattern, so never for a rejected batch (#164).
   */
  const [notice, setNotice] = useState<{ id: string; text: string; split?: string } | null>(null);
  // Subtype pattern the "Is a kind of" gesture gave each root, so leaving can take it back (#224).
  // shortcut: lost when the panel closes, and then a pattern with params counts as the user's own; lift it to Canvas if that bites.
  const gave = useRef(new Map<string, string>());
  // The relationship last added from this object's panel: its sentence shows once the model has it, so never for a refused or cancelled one.
  const [added, setAdded] = useState<{ on: string; id: string } | null>(null);
  const object = selection?.kind === 'object' ? doc.objects.find((o) => o.id === selection.id) : undefined;
  const owner = selection?.kind === 'attribute' ? doc.objects.find((o) => o.attributes.some((a) => a.id === selection.id)) : undefined;
  const attribute = owner?.attributes.find((a) => a.id === selection!.id);
  const rel = selection?.kind === 'relationship' ? doc.relationships.find((r) => r.id === selection.id) : undefined;
  const addedRel = added && added.on === object?.id ? doc.relationships.find((r) => r.id === added.id) : undefined;
  const cameFrom = rel && doc.objects.find((o) => o.id === selection!.via);
  // A physicalize run: only per model or relationship change, not per render (drags re-render the panel).
  const fk = useMemo(() => (rel ? fkMappings(doc).get(rel.id) : undefined), [doc, rel]);

  /** The one Advanced section of a panel. A problem inside is never left folded away or hidden: `problem`, or an error at one of its fields under `path`. */
  const advancedSection = (path: string, children: ReactNode, problem = false) => {
    const shown = problem || diagnostics.some((d) => d.severity === 'error' && d.path.startsWith(`${path}/`) && ADVANCED_KEYS.has(d.path.slice(path.length + 1).split('/')[0]!));
    if (layer === 'conceptual' && !shown) return null;
    return (
      <details className="stc-advanced" open={advanced || shown} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
        <summary>Advanced</summary>
        {children}
      </details>
    );
  };

  if (object) {
    const [nameField, ...moreFields] = objectFields(supertypeOptions(doc, object.id));
    const physProblems = diagnostics.filter((d) => d.code === 'PHYS_PARAM_INVALID' && d.objectId === object.id && d.path === `/objects/${doc.objects.indexOf(object)}`);
    const toggleLayer = (l: Layer, on: boolean) => {
      const layers = (['conceptual', 'logical'] as const).filter((x) => (x === l ? on : object.layers.includes(x)));
      if (layers.length) emit(edit.setLayers(object.id, layers as [Layer, ...Layer[]]));
    };
    const n = object.attributes.length;
    const phys = object.physicalization;
    /**
     * D70: the root of the kind tree decides how every level is stored. Subtype patterns are offered only on a root
     * that has kinds; any kind, at any level, gets only 1:1 (#147, SPEC Subtypes). `via`: the root's subtype.* pattern
     * that stores this object, if any.
     */
    const root = rootOf(object, doc.objects);
    const isKind = root !== object;
    const via = isKind && root.physicalization?.pattern.startsWith('subtype.') ? root.physicalization.pattern : undefined;
    const offered = !isKind && doc.objects.some((o) => o.supertype === object.id) ? ['1:1', 'subtype.rollup', 'subtype.split'] : ['1:1'];
    // A pattern set anyway (hand-edited, imported, or left over from before it became a kind) stays visible with its error.
    const patterns = phys && !offered.includes(phys.pattern) ? [...offered, phys.pattern] : offered;
    // A kind with its own non-1:1 pattern (#164, D70), or a subtype pattern without kinds (#234): core's problem, in plain words, with a reset.
    const ownPattern = phys && phys.pattern !== '1:1' ? diagnostics.find((d) => d.objectId === object.id && d.path.endsWith('/physicalization/pattern') && (isKind || d.code === 'PHYS_PARAM_IGNORED')) : undefined;
    // Under split a kind's table links to its direct parent's (D70), which is not the root below the first level.
    const parent = via === 'subtype.split' && object.supertype !== root.id ? doc.objects.find((o) => o.id === object.supertype) : undefined;
    /**
     * One gesture (#152, D70): naming X as supertype makes X's tree root store its kinds, in the same batch, when the
     * root has no subtype.* pattern yet: the pattern this object used for its own kinds if it had one, else a table
     * per kind. The object's own subtype.* pattern moves to the root (only the root may have one), keeping its history
     * and params on a 1:1 pattern. The root keeps its history (D68: a split supertype versions on its own).
     * The root of the tree it leaves stops storing kinds, in the same batch, once it has none left (#224): core ignores
     * a subtype.* pattern without kinds, with a warning. A pattern with params that this gesture did not set is the user's own and stays.
     */
    const setField = (k: string, v: unknown) => {
      if (k === 'supertype') setNotice(null);
      const x = k === 'supertype' ? doc.objects.find((o) => o.id === v) : undefined;
      const after = doc.objects.map((o) => (o === object ? { ...o, supertype: v as string | undefined } : o));
      const was = root.physicalization;
      const orphaned =
        k === 'supertype' && isKind && was?.pattern.startsWith('subtype.') && (!was.params || gave.current.get(root.id) === was.pattern) &&
        !after.some((o) => o.id !== root.id && o.layers.includes('logical') && rootOf(o, after) === root);
      const ops = [...edit.setField('object', object.id, k, v), ...(orphaned ? toOneToOne(root.id, was!) : [])];
      if (!x?.layers.includes('logical')) return emit(ops);
      const top = rootOf(x, doc.objects);
      const own = phys?.pattern.startsWith('subtype.') ? phys.pattern : undefined;
      const demote = own ? toOneToOne(object.id, phys!) : [];
      if (top.physicalization?.pattern.startsWith('subtype.')) return emit([...ops, ...demote]);
      const pattern = own ?? 'subtype.split';
      setNotice({ id: object.id, split: top.id, text: `${top.name} now stores its kinds as ${storedAs(pattern)}. Change it in ${top.name}'s settings.` });
      gave.current.set(top.id, pattern);
      emit([...ops, ...demote, ...edit.setPhysicalization(top.id, { ...top.physicalization, pattern })]);
    };
    return (
      <aside key={object.id} className="stc-panel" aria-label={`Properties of object ${object.name}`}>
        <h2>{object.name}</h2>
        <button
          type="button"
          onClick={() => {
            emit(edit.removeObject(doc, object.id));
            select(null);
          }}
        >
          Delete object
        </button>
        <Fields defs={[nameField!]} values={object} onCommit={setField} />
        <section className="stc-panel-section" aria-label="Attributes">
          <h3>Attributes</h3>
          {/* Above the list, so it stays in view however many attributes there are. */}
          <AddAttributeForm onAdd={(...a) => emit(edit.addAttribute(object.id, ...a))} />
          {/* Read-only: the key is set per attribute (Key: Primary), D67. */}
          <p className="stc-field">
            Key: {object.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.name).join(', ') || '(none: set Key to Primary on an attribute)'}
          </p>
          <ol className="stc-panel-list">
            {object.attributes.map((a, i) => (
              <li key={a.id}>
                <button type="button" className="stc-link" onClick={() => select({ kind: 'attribute', id: a.id })}>
                  {a.name}
                </button>
                <button type="button" aria-label={`Move ${a.name} up`} disabled={i === 0} onClick={() => emit(edit.moveAttribute(a.id, object.id, i - 1))}>
                  Up
                </button>
                <button type="button" aria-label={`Move ${a.name} down`} disabled={i === n - 1} onClick={() => emit(edit.moveAttribute(a.id, object.id, i + 1))}>
                  Down
                </button>
                <button type="button" aria-label={`Delete ${a.name}`} onClick={() => emit(edit.removeAttribute(doc, a.id))}>
                  Delete
                </button>
              </li>
            ))}
          </ol>
        </section>
        <section className="stc-panel-section" aria-label="Relationships">
          <h3>Relationships</h3>
          <ul className="stc-panel-list">
            {doc.relationships
              .filter((r) => r.from === object.id || r.to === object.id)
              .map((r) => (
                <li key={r.id}>
                  <button type="button" className="stc-link" onClick={() => select({ kind: 'relationship', id: r.id, via: object.id })}>
                    {r.name}
                  </button>
                </li>
              ))}
          </ul>
          <AddRelationship
            doc={doc}
            object={object}
            onAdd={(parent) => {
              const ops = edit.connect(doc, { object: object.id }, { object: parent });
              setAdded({ on: object.id, id: (ops[0] as { id: string }).id });
              emit(ops);
            }}
          />
          {addedRel && (
            <div role="group" aria-label="New relationship">
              <p className="stc-muted" role="status">
                Added {addedRel.name}.
              </p>
              <SentenceEditor rel={addedRel} from={objectName(doc, addedRel.from)} to={objectName(doc, addedRel.to)} emit={emit} />
              <SwapButton doc={doc} rel={addedRel} onSwap={() => emit(edit.redrawReversed(addedRel))} />
            </div>
          )}
        </section>
        <Fields defs={moreFields.filter((d) => !d.advanced)} values={object} onCommit={setField} />
        <TagSuggestions doc={doc} object={object} diagnostics={diagnostics} onAdd={(t) => emit(edit.setField('object', object.id, 'tags', [...(object.tags ?? []), t]))} />
        {notice?.id === object.id && (!notice.split || doc.objects.find((o) => o.id === notice.split)?.physicalization?.pattern.startsWith('subtype.')) && (
          <p className="stc-muted" role="status">
            {notice.text}
          </p>
        )}
        <fieldset className="stc-field">
          <legend>Layers</legend>
          {(['conceptual', 'logical'] as const).map((l) => (
            <label key={l}>
              <input type="checkbox" checked={object.layers.includes(l)} onChange={(e) => toggleLayer(l, e.target.checked)} /> {l}
            </label>
          ))}
        </fieldset>
        {advancedSection(
          `/objects/${doc.objects.indexOf(object)}`,
          <>
            <Fields defs={moreFields.filter((d) => d.advanced)} values={object} onCommit={setField} />
            <PhysicalizationEditor target={object.id} value={phys} patterns={patterns} patternRequired fixedPattern={via && '1:1'}
              example={OBJECT_PARAMS_EXAMPLE}
              emit={emit}
              form={(setParams) => <ObjectParamsForm key={object.id} object={object} via={via} onChange={setParams} />}
            >
              {via && (
                <p className="stc-muted">
                  Stored with{' '}
                  <button type="button" className="stc-link" onClick={() => select({ kind: 'object', id: root.id })}>
                    {root.name}
                  </button>{' '}
                  ({storedAs(via)}).{parent ? ` Its table links to ${parent.name}'s.` : ''}
                  {via === 'subtype.rollup' ? ` Only its column names can be changed here. Its history follows ${root.name}'s History setting.` : ''}
                </p>
              )}
              {ownPattern && phys && (
                <div className="stc-field-warning" role="note">
                  {plainText(doc, ownPattern) ?? ownPattern.message}{' '}
                  <button
                    type="button"
                    onClick={() => emit(isKind ? toOneToOne(object.id, phys) : (ownPattern.fixes![0]!.ops as ModelOpBatch))}
                  >
                    {via ? `Reset to stored with ${root.name}` : 'Reset to its own table'}
                  </button>
                </div>
              )}
              {/* D68: anywhere but a rolled-up kind, whose supertype decides; one set there anyway stays shown so it can be turned off. */}
              {(phys?.pattern ?? (via && '1:1')) && (via !== 'subtype.rollup' || hasHistory(phys)) && (
                <Field
                  def={{ key: 'history', label: 'History', kind: { options: [['scd2', 'Keep every version (SCD2)']] }, unsetLabel: 'None' }}
                  value={phys?.history}
                  onCommit={(h) => {
                    const next: ObjectPhysicalization = { ...phys, pattern: phys?.pattern ?? '1:1', history: h as ObjectPhysicalization['history'] };
                    if (h === undefined) delete next.history;
                    emit(edit.setPhysicalization(object.id, next));
                  }}
                />
              )}
              {physProblems.map((d, i) => (
                <p key={i} className="stc-field-error">
                  {plainText(doc, d) ?? d.message}
                </p>
              ))}
            </PhysicalizationEditor>
          </>,
          physProblems.length > 0 || ownPattern !== undefined,
        )}
      </aside>
    );
  }

  if (owner && attribute) {
    const vvls: Options = [
      ...doc.vvls.map((v) => [v.id, v.name] as const),
      ...doc.imports.flatMap((i) => i.vvls.map((v) => [`${i.model}:${v}`, `${i.model}:${v}`] as const)),
    ];
    const fields = attributeFields(vvls).filter((d) => appliesTo(d.key, attribute.logicalType));
    const setField = (k: string, v: unknown) => emit(k === 'logicalType' ? edit.setType(attribute, v as LogicalType) : edit.setField('attribute', attribute.id, k, v));
    return (
      <aside key={attribute.id} className="stc-panel" aria-label={`Properties of attribute ${attribute.name}`}>
        <Breadcrumb object={owner} kind="attribute" name={attribute.name} select={select} />
        <h2>{attribute.name}</h2>
        <button
          type="button"
          onClick={() => {
            emit(edit.removeAttribute(doc, attribute.id));
            select({ kind: 'object', id: owner.id });
          }}
        >
          Delete attribute
        </button>
        <Fields defs={fields.filter((d) => !d.advanced)} values={attribute} onCommit={setField} />
        {advancedSection(
          `/objects/${doc.objects.indexOf(owner)}/attributes/${owner.attributes.indexOf(attribute)}`,
          <Fields defs={fields.filter((d) => d.advanced)} values={attribute} onCommit={setField} />,
        )}
      </aside>
    );
  }

  if (rel) {
    const objects: Options = doc.objects.map((o) => [o.id, o.name] as const);
    return (
      <aside key={rel.id} className="stc-panel" aria-label={`Properties of relationship ${rel.name}`}>
        {cameFrom && <Breadcrumb object={cameFrom} kind="relationship" name={rel.name} select={select} />}
        <h2>{rel.name}</h2>
        <button
          type="button"
          onClick={() => {
            emit(edit.removeRelationship(doc, rel.id));
            select(null);
          }}
        >
          Delete relationship
        </button>
        <section className="stc-panel-section" aria-label="In a sentence">
          <SentenceEditor rel={rel} from={objectName(doc, rel.from)} to={objectName(doc, rel.to)} emit={emit} />
        </section>
        <Fields defs={relationshipFields(objects)} values={rel} onCommit={(k, v) => emit(edit.setField('relationship', rel.id, k, v))} />
        <KeysSection doc={doc} rel={rel} fk={fk} select={select} emit={emit} />
        {advancedSection(
          `/relationships/${doc.relationships.indexOf(rel)}`,
          <PhysicalizationEditor target={rel.id} value={rel.physicalization} patterns={['bridge']} patternRequired={false} example={RELATIONSHIP_PARAMS_EXAMPLE}
            emit={emit}
            form={(setParams) => <RelationshipParamsForm key={rel.id} rel={rel} fk={fk} onChange={setParams} />}
          />,
        )}
      </aside>
    );
  }

  return (
    <aside className="stc-panel" aria-label="Properties">
      <p className="stc-muted">Select an object, attribute or relationship to edit it.</p>
    </aside>
  );
}
