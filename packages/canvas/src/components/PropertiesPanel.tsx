// Properties and physicalization side panel for the selected object, attribute or relationship. It reads
// the model from props and emits one op batch per commit; it never changes the model itself.
import { createContext, useContext, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { fkMappings, identifyingBlocked, patternOf, problemsOf, rootOf, setIdentifying, type FkMapping } from '@stc/core/query';
import type { Layer, LogicalType, ModelDoc, ModelObject, ModelOpBatch, ObjectPhysicalization, Relationship, RelationshipPhysicalization } from '@stc/schema';
import type { Diagnostic } from '@stc/core';
import * as edit from '../edit/ops.js';
import { holderText, objectName, pairLine, pairText } from '../view/keys.js';
import { attributeFields, identifyingHelp, KEY_KINDS, objectFields, objectParams, opts, PATTERN_LABELS, relationshipFields, relationshipParams, type FieldDef, type FieldKind, type Options, type ParamMeta } from '../view/fields.js';
import { modelTags, typeLabel, type ViewLayer } from '../view/graph.js';
import { problemText } from '../view/problems.js';
import { AddAttributeForm } from './AddAttributeForm.js';
import { AddRelationship } from './AddRelationship.js';
import type { Selection } from './context.js';
import { LearnMore } from './LearnMore.js';
import { SentenceEditor } from './SentenceEditor.js';

// Worked examples use the retail-lending Loan's ids (test/edit.test.tsx applies each one with core).
const OBJECT_PARAMS_EXAMPLE = { partitionBy: ['att_maturity_date'], columns: [{ attr: 'att_loan_id', physicalName: 'loan_no' }] };
const RELATIONSHIP_PARAMS_EXAMPLE = { fkReferences: 'businessKey' };

/** The keys shown in the Advanced section. */
const ADVANCED_KEYS: ReadonlySet<string> = new Set(['physicalization', ...[...objectFields([]), ...attributeFields([])].filter((d) => d.advanced).map((d) => d.key)]);
/** Physicalization settings shown under Key and history (#313), not in Advanced. */
const ON_TOP = ['physicalization/history', 'physicalization/params/surrogateKey'] as const;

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

/** What the errors at a place in the model (a JSON pointer, or anything below it) say, for the field that shows it (#313). */
const FieldErrors = createContext<(path: string) => string[]>(() => []);

/** One labelled field, marked when an error is about `path`. Tick boxes and selects commit on change; text commits on blur or Enter, and only when the value changed. */
export function Field({ def, value, path, onCommit }: { def: FieldDef; value: unknown; path?: string; onCommit(value: unknown): void }) {
  const id = useId();
  const helpId = `${id}-help`;
  const [error, setError] = useState<string | null>(null);
  const errorsAt = useContext(FieldErrors);
  const found = path === undefined ? [] : errorsAt(path);
  const errorId = `${id}-error`;
  const invalid = error !== null || found.length > 0;
  /** Set on every control, so the mark and its text are read out with the field. */
  const aria = { 'aria-invalid': invalid || undefined, 'aria-describedby': [def.help && helpId, invalid && errorId].filter(Boolean).join(' ') || undefined };
  const shown = format(def.kind, value);
  const commit = (text: string) => {
    const r = parseField(def.kind, text);
    if ('error' in r) return setError(r.error);
    if (r.value === undefined && def.required) return setError(`${def.label} is required.`);
    setError(null);
    if (JSON.stringify(r.value) !== JSON.stringify(value)) onCommit(r.value);
  };
  let input;
  if (def.kind === 'bool') {
    // Unticked is unset, never a stored false.
    input = <input id={id} type="checkbox" {...aria} checked={value === true} disabled={def.disabled} onChange={(e) => onCommit(e.target.checked || undefined)} />;
  } else if (typeof def.kind === 'object') {
    const { options } = def.kind;
    input = (
      <select id={id} {...aria} value={shown} onChange={(e) => commit(e.target.value)}>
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
    input = <textarea id={id} {...aria} key={shown} className="stc-json" defaultValue={shown} rows={3} placeholder={placeholder} onBlur={(e) => commit(e.target.value)} />;
  } else if (def.kind === 'longtext') {
    // Enter commits like a one-line field; Shift+Enter starts a new line.
    input = (
      <textarea
        id={id}
        {...aria}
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
        {...aria}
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
    <div className={`stc-field${invalid ? ' stc-field-invalid' : ''}`}>
      <span>
        {def.kind === 'bool' && input} <label htmlFor={id}>{def.label}</label>
        {def.help && <Tip text={def.help} />}
      </span>
      {def.kind !== 'bool' && input}
      {def.action && (
        <button type="button" onClick={def.action.run}>
          {def.action.label}
        </button>
      )}
      {(def.help || def.guide) && (
        <div className="stc-muted">
          {def.help && <span id={helpId}>{def.help}</span>} <LearnMore topic={def.guide} about={def.label} />
        </div>
      )}
      {invalid && (
        <div id={errorId} className="stc-field-error" role={error ? 'alert' : undefined}>
          {error ?? found.map((text) => `Error: ${text}`).join(' ')}
        </div>
      )}
    </div>
  );
}

/** `at`: the pointer of the element whose fields these are. */
function Fields({ defs, values, at, onCommit }: { defs: FieldDef[]; values: object; at: string; onCommit(key: string, value: unknown): void }) {
  return (
    <>
      {defs.map((d) => (
        <Field key={d.key} def={d} value={(values as Record<string, unknown>)[d.key]} path={`${at}/${d.key === 'history' ? 'physicalization/history' : d.key}`} onCommit={(v) => onCommit(d.key, v)} />
      ))}
    </>
  );
}

/**
 * Local objects that `id` may name as supertype: not itself, nor one whose supertype chain already reaches it
 * (that would be a cycle). Core's SUPERTYPE_INVALID still has the final say.
 */
export function supertypeOptions(doc: ModelDoc, id: string): Options {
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

const KINDS_HELP = "How this object and its kinds become tables: a table per kind (subtype.split, the default), one table for all kinds (subtype.rollup), or separate tables that are not linked to each other (1:1).";
export const storedAs = (pattern: string) => (pattern === 'subtype.rollup' ? 'one table for all kinds' : 'a table per kind');
/** History on (D68, #160). */
const hasHistory = (p: ObjectPhysicalization | undefined): boolean => p?.history === 'scd2';

/** Pattern, a form for its params (#150) and the same params as JSON. Objects need a pattern; a relationship with neither uses the default (D61). */
function PhysicalizationEditor({
  target,
  at,
  value,
  patterns,
  patternRequired,
  defaultPattern,
  fixedPattern,
  example,
  emit,
  form,
  children,
}: {
  target: string;
  /** The pointer of the physicalization. */
  at: string;
  value: ObjectPhysicalization | RelationshipPhysicalization | undefined;
  patterns: readonly string[];
  patternRequired: boolean;
  /** What core uses when none is set, on a parent with kinds (D78): named in the picker, and written when params or history need a pattern. */
  defaultPattern?: string;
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
  const set = (chosen: unknown, params: unknown) => {
    // history (D68) rides along with any pattern or params edit.
    const keep = value && 'history' in value && value.history ? { history: value.history } : {};
    const p = chosen ?? (params !== undefined || 'history' in keep ? defaultPattern : undefined);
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
            unsetLabel: defaultPattern ? `Default: ${storedAs(defaultPattern)}` : patternRequired ? '(none)' : 'default (bridge for M:N, FK otherwise)',
            help: patterns.some((p) => p in PATTERN_LABELS) ? KINDS_HELP : undefined,
            guide: patterns.some((p) => p in PATTERN_LABELS) ? 'object.pattern' : undefined,
          }}
          value={pattern}
          path={`${at}/pattern`}
          onCommit={(p) => set(p, value?.params)}
        />
      )}
      {children}
      {(pattern !== undefined || defaultPattern !== undefined || !patternRequired) && (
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
      <div className="stc-muted">
        <span id={id}>{m.description}</span> <LearnMore topic={m.guide} about={m.title} />
      </div>
      {children}
      {ignored && <Ignored m={m} />}
    </fieldset>
  );
}

/** A list param: one row of controls per item, and a new row that is added once its required controls are filled. */
function RecordList({ m, at, cols, rows, ignored, onChange }: { m: ParamMeta; at: string; cols: FieldDef[]; rows: Params[] | undefined; ignored: boolean; onChange(rows: Params[] | undefined): void }) {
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
            <Field key={c.key} def={{ ...c, label: `${m.title}, row ${i + 1}: ${c.label}`, help: undefined }} value={row[c.key]} path={`${at}/${i}/${c.key}`} onCommit={(v) => onChange(list.map((r, j) => (j === i ? put(r, c.key, v) : r)))} />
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

/** The surrogate key, beside the key it stands in for (#313). Setting one on an object without a pattern also writes the pattern it has now, in the same batch. */
function SurrogateKey({ doc, object, at, ignored, emit }: { doc: ModelDoc; object: ModelObject; at: string; ignored: boolean; emit(ops: ModelOpBatch): void }) {
  const { params: old, ...phys } = object.physicalization ?? { pattern: patternOf(object, doc.objects) };
  const sk = (old as Params | undefined)?.surrogateKey as { strategy: string; name?: string } | undefined;
  const m = objectParams.surrogateKey;
  const set = (v: unknown) => {
    const params = orUnset(put(old, 'surrogateKey', v));
    emit(edit.setPhysicalization(object.id, { ...phys, ...(params ? { params } : {}) } as ObjectPhysicalization));
  };
  return (
    <Group m={m} ignored={ignored}>
      <Field def={sub(m, 'strategy', { options: Object.entries(KEY_KINDS) }, { unsetLabel: DEFAULT })} value={sk?.strategy} path={`${at}/strategy`} onCommit={(v) => set(v === undefined ? undefined : { ...sk, strategy: v })} />
      {sk && sk.strategy !== 'none' && <Field def={sub(m, 'name', 'text')} value={sk.name} path={`${at}/name`} onCommit={(v) => set(put(sk, 'name', v))} />}
    </Group>
  );
}

/**
 * Object params but the surrogate key. Only those the pattern uses are offered (the rest would draw PHYS_PARAM_IGNORED); one that is set
 * anyway stays shown with that warning. `via`: the supertype's subtype.* pattern that realizes this object, if any.
 */
function ObjectParamsForm({ object, at, via, onChange }: { object: ModelObject; at: string; via: string | undefined; onChange(p: Params | undefined): void }) {
  const pattern = object.physicalization?.pattern ?? '1:1';
  const params = (object.physicalization?.params ?? {}) as Params;
  // Mirrors core's PHYS_PARAM_IGNORED checks (one-to-one.ts, subtype.ts); test/params.test.tsx checks them against core.
  const uses = (k: string) =>
    via === 'subtype.rollup' ? k === 'columns' : k === 'scd2' ? object.physicalization?.history === 'scd2' : k === 'discriminatorColumn' ? pattern === 'subtype.rollup' : true;
  const show = (k: string) => uses(k) || params[k] !== undefined;
  const set = (k: string) => (v: unknown) => onChange(orUnset(put(params, k, v)));
  const m = objectParams;
  const attrs: Options = object.attributes.map((a) => [a.id, a.name] as const);
  return (
    <>
      {show('tableName') && (
        <>
          <Field def={{ key: 'tableName', label: m.tableName.title, kind: 'text', help: m.tableName.description, guide: m.tableName.guide }} value={params.tableName} path={`${at}/tableName`} onCommit={set('tableName')} />
          {!uses('tableName') && <Ignored m={m.tableName} />}
        </>
      )}
      {show('scd2') && (
        <Group m={m.scd2} ignored={!uses('scd2')}>
          {['validFrom', 'validTo', 'isCurrent'].map((f) => (
            <Field key={f} def={sub(m.scd2, f, 'text')} value={(params.scd2 as Params | undefined)?.[f]} path={`${at}/scd2/${f}`} onCommit={(v) => set('scd2')(orUnset(put(params.scd2 as Params, f, v)))} />
          ))}
        </Group>
      )}
      {show('discriminatorColumn') && (
        <>
          <Field def={{ key: 'discriminatorColumn', label: m.discriminatorColumn.title, kind: 'text', help: m.discriminatorColumn.description, guide: m.discriminatorColumn.guide }} value={params.discriminatorColumn} path={`${at}/discriminatorColumn`} onCommit={set('discriminatorColumn')} />
          {!uses('discriminatorColumn') && <Ignored m={m.discriminatorColumn} />}
        </>
      )}
      {show('columns') && (
        <RecordList
          m={m.columns}
          at={`${at}/columns`}
          cols={[sub(m.columns, 'attr', { options: attrs }, { required: true }), sub(m.columns, 'physicalName', 'text'), sub(m.columns, 'physicalType', 'text')]}
          rows={params.columns as Params[] | undefined}
          ignored={!uses('columns')}
          onChange={set('columns')}
        />
      )}
      {show('auditColumns') && (
        <RecordList
          m={m.auditColumns}
          at={`${at}/auditColumns`}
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
          at={`${at}/tableProperties`}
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
function RelationshipParamsForm({ rel, at, fk, onChange }: { rel: Relationship; at: string; fk: FkMapping | undefined; onChange(p: Params | undefined): void }) {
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
          guide: m.fkReferences.guide,
        }}
        value={params.fkReferences}
        path={`${at}/fkReferences`}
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
                  path={pins.some(pinOf(e.end, attr)) ? `${at}/fkColumns/${pins.findIndex(pinOf(e.end, attr))}` : undefined}
                  onCommit={(v) => pinName(e.end, attr, v)}
                />
              );
            }),
          )}
        </Group>
      )}
      {show('tableName') && (
        <>
          <Field def={{ key: 'tableName', label: m.tableName.title, kind: 'text', help: m.tableName.description, guide: m.tableName.guide }} value={params.tableName} path={`${at}/tableName`} onCommit={set('tableName')} />
          {!uses('tableName') && <Ignored m={m.tableName} />}
        </>
      )}
      {show('auditColumns') && (
        <RecordList
          m={m.auditColumns}
          at={`${at}/auditColumns`}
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
      <p>
        {holderText(doc, rel, fk)} <LearnMore topic="relationship.keys" about="foreign keys" />
      </p>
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
      <IdentifyingToggle doc={doc} rel={rel} state={fk?.identifying ?? 'no'} emit={emit} />
      {parent && (
        <button type="button" className="stc-link" onClick={() => select({ kind: 'object', id: parent.id })}>
          Change {parent.name}&apos;s key or surrogate key
        </button>
      )}{' '}
      <SwapButton doc={doc} rel={rel} onSwap={() => emit(edit.swapDirection(rel))} />
    </section>
  );
}

/** Whether the foreign key is part of the child's key (D75), or why it cannot be. Partly on: a click completes it, or clears it when it cannot be completed. */
export function IdentifyingToggle({ doc, rel, state, emit }: { doc: ModelDoc; rel: Relationship; state: FkMapping['identifying']; emit(ops: ModelOpBatch): void }) {
  const noteId = useId();
  const blocked = useMemo(() => identifyingBlocked(doc, rel.id), [doc, rel.id]);
  const [parent, child] = [objectName(doc, rel.from), objectName(doc, rel.to)];
  const keys = doc.objects.find((o) => o.id === rel.to)?.attributes.filter((a) => a.keyRole === 'primary') ?? [];
  const notes = [
    state === 'partly' && `Only some of ${parent}'s key is part of ${child}'s key now.${blocked ? '' : ' Click to add the rest.'}`,
    state === 'yes' && rel.cardinality === '1:N' && keys.every((a) => a.fkOf?.relationship === rel.id) && `Each ${parent} can have only one ${child} until ${child} also has a key attribute of its own.`,
    state !== 'yes' && blocked,
  ].filter(Boolean);
  return (
    <div className="stc-field">
      <label>
        <input
          type="checkbox"
          checked={state === 'yes'}
          ref={(el) => {
            if (el) el.indeterminate = state === 'partly';
          }}
          disabled={state === 'no' && blocked !== undefined}
          aria-describedby={noteId}
          onChange={() => emit(setIdentifying(doc, rel.id, state === 'no' || (state === 'partly' && !blocked)))}
        />{' '}
        Part of {child}&apos;s key
      </label>
      <p className="stc-muted">
        <span id={noteId}>{notes.length ? notes.join(' ') : identifyingHelp(parent, child)}</span> <LearnMore topic="relationship.identifying" about={`part of ${child}'s key`} />
      </p>
    </div>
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
            {problemText(doc, d)}
          </p>
        ))}
    </>
  );
}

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

export interface PropertiesPanelProps {
  doc: ModelDoc;
  selection: Selection;
  select(s: Selection): void;
  emit(ops: ModelOpBatch): void;
  /** Posts the batch that adds a code list, then opens the list (`ref`) for typing. */
  addCodeList(ref: string, ops: ModelOpBatch): void;
  /** The model's current diagnostics: warnings the panel offers a fix for, and ones about a control, shown next to it. */
  diagnostics?: readonly Diagnostic[];
  /** The layer on screen: Conceptual hides the Advanced section. */
  layer?: ViewLayer;
}

export function PropertiesPanel(props: PropertiesPanelProps) {
  const { doc, diagnostics } = props;
  const errorsAt = useMemo(() => {
    const errors = (diagnostics ?? []).filter((d) => d.severity === 'error');
    return (path: string) => [...new Set(errors.filter((d) => d.path === path || d.path.startsWith(`${path}/`)).map((d) => problemText(doc, d)))];
  }, [doc, diagnostics]);
  return (
    <FieldErrors.Provider value={errorsAt}>
      <Panel {...props} />
    </FieldErrors.Provider>
  );
}

function Panel({ doc, selection, select, emit, addCodeList, diagnostics = [], layer }: PropertiesPanelProps) {
  // Whether Advanced is open; kept from object to object while the panel is open.
  const [advanced, setAdvanced] = useState(false);
  /**
   * What the last "Is a kind of" gesture did to the other object, shown while this object stays selected.
   * With `split`, only once the model shows that object storing its kinds together, so never for a rejected batch (#164).
   */
  const [notice, setNotice] = useState<{ id: string; text: string; split?: string } | null>(null);
  // Subtype pattern the "Is a kind of" gesture gave each root, so leaving can take it back (#224).
  // shortcut: lost when the panel closes, and then a pattern with params counts as the user's own; lift it to Canvas if that bites.
  const gave = useRef(new Map<string, string>());
  // The relationship last added from this object's panel: its sentence shows once the model has it, so never for a refused or cancelled one.
  // `known`: the relationships before it, since the prompt for a self link can still give it another name and so another id (#285).
  const [added, setAdded] = useState<{ on: string; to: string; known: ReadonlySet<string> } | null>(null);
  const object = selection?.kind === 'object' ? doc.objects.find((o) => o.id === selection.id) : undefined;
  const owner = selection?.kind === 'attribute' ? doc.objects.find((o) => o.attributes.some((a) => a.id === selection.id)) : undefined;
  const attribute = owner?.attributes.find((a) => a.id === selection!.id);
  const rel = selection?.kind === 'relationship' ? doc.relationships.find((r) => r.id === selection.id) : undefined;
  const addedRel = added && added.on === object?.id ? doc.relationships.find((r) => !added.known.has(r.id) && ((r.to === added.on && r.from === added.to) || (r.from === added.on && r.to === added.to))) : undefined;
  const cameFrom = rel && doc.objects.find((o) => o.id === selection!.via);
  // A physicalize run: only per model or relationship change, not per render (drags re-render the panel).
  const fk = useMemo(() => (rel ? fkMappings(doc).get(rel.id) : undefined), [doc, rel]);

  const problems = useMemo(() => problemsOf(doc, diagnostics), [doc, diagnostics]);

  /** The one Advanced section of a panel. A problem inside is never left folded away or hidden: `problem`, or an error at one of its fields under `path`. */
  const advancedSection = (path: string, children: ReactNode, problem = false) => {
    const shown =
      problem ||
      diagnostics.some((d) => {
        const at = d.path.slice(path.length + 1);
        return d.severity === 'error' && d.path.startsWith(`${path}/`) && ADVANCED_KEYS.has(at.split('/')[0]!) && !ON_TOP.some((p) => at.startsWith(p));
      });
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
    const at = `/objects/${doc.objects.indexOf(object)}`;
    const noKey = problems.find((p) => p.missingKey && p.cause.objectId === object.id)?.cause;
    const toggleLayer = (l: Layer, on: boolean) => {
      const layers = (['conceptual', 'logical'] as const).filter((x) => (x === l ? on : object.layers.includes(x)));
      if (layers.length) emit(edit.setLayers(object.id, layers as [Layer, ...Layer[]]));
    };
    const phys = object.physicalization;
    /** Conceptual leaves out how tables are stored (#206), except to show an error there. */
    const onTop = (p: (typeof ON_TOP)[number]) =>
      layer !== 'conceptual' || diagnostics.some((d) => d.severity === 'error' && d.path.startsWith(`${at}/${p}`));
    /**
     * D70: the root of the kind tree decides how every level is stored. Subtype patterns are offered only on a root
     * that has kinds; any kind, at any level, gets only 1:1 (#147, SPEC Subtypes). `via`: the root's subtype.* pattern
     * that stores this object, if any.
     */
    const root = rootOf(object, doc.objects);
    const isKind = root !== object;
    const storesKinds = (o: ModelObject) => patternOf(o, doc.objects).startsWith('subtype.');
    const byDefault = patternOf({ ...object, physicalization: undefined }, doc.objects);
    const via = isKind && storesKinds(root) ? patternOf(root, doc.objects) : undefined;
    const offered = !isKind && doc.objects.some((o) => o.supertype === object.id) ? ['1:1', 'subtype.rollup', 'subtype.split'] : ['1:1'];
    // A pattern set anyway (hand-edited, imported, or left over from before it became a kind) stays visible with its error.
    const patterns = phys && !offered.includes(phys.pattern) ? [...offered, phys.pattern] : offered;
    // A kind with its own non-1:1 pattern (#164, D70), or a subtype pattern without kinds (#234): core's problem, in plain words, with a reset.
    const ownPattern = phys && phys.pattern !== '1:1' ? diagnostics.find((d) => d.objectId === object.id && d.path.endsWith('/physicalization/pattern') && (isKind || d.code === 'PHYS_PARAM_IGNORED')) : undefined;
    // Under split a kind's table links to its direct parent's (D70), which is not the root below the first level.
    const parent = via === 'subtype.split' && object.supertype !== root.id ? doc.objects.find((o) => o.id === object.supertype) : undefined;
    // A parent that starts to keep history stays in its children's keys (#296), in the same batch.
    const emitKeeping = (ops: ModelOpBatch) => emit(edit.keeping(doc, ops));
    const setField = (k: string, v: unknown) => {
      if (k !== 'supertype') return emit(edit.setField('object', object.id, k, v));
      const { ops, stored } = edit.setSupertype(doc, [object.id], v as string | undefined, gave.current);
      setNotice(stored ? { id: object.id, split: stored.root.id, text: `${stored.root.name} now stores its kinds as ${storedAs(stored.pattern)}. Change it in ${stored.root.name}'s settings.` } : null);
      if (stored?.written) gave.current.set(stored.root.id, stored.pattern);
      emit(ops);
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
        <Fields defs={[nameField!]} values={object} at={at} onCommit={setField} />
        <section className="stc-panel-section" aria-label="Key and history">
          <h3>Key and history</h3>
          {/* Read-only: the key is set per attribute (Key: Primary), D67. */}
          <p className={`stc-field${noKey?.severity === 'error' ? ' stc-field-invalid' : ''}`}>
            Key: {object.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.name).join(', ') || '(none: set Key to Primary on an attribute)'}
            {noKey && (
              <span className={noKey.severity === 'error' ? 'stc-field-error' : 'stc-field-warning'}>
                {noKey.severity === 'error' ? 'Error' : 'Warning'}: {problemText(doc, noKey)}
              </span>
            )}
          </p>
          {/* A stored kind shares its parent's key; one set there anyway stays shown with the warning. */}
          {(!via || phys?.params?.surrogateKey !== undefined) && onTop(ON_TOP[1]) && <SurrogateKey doc={doc} object={object} at={`${at}/${ON_TOP[1]}`} ignored={via !== undefined} emit={emit} />}
          {/* D68: anywhere but on a rolled-up kind, whose supertype decides; one set there anyway stays shown so it can be turned off. */}
          {(via !== 'subtype.rollup' || hasHistory(phys)) && onTop(ON_TOP[0]) && (
            <Field def={moreFields.find((d) => d.key === 'history')!} value={phys?.history} path={`${at}/${ON_TOP[0]}`} onCommit={(v) => emit(edit.setHistory(doc, [object.id], v as ObjectPhysicalization['history']))} />
          )}
        </section>
        <section className="stc-panel-section" aria-label="Attributes">
          <h3>Attributes</h3>
          {/* Above the list, so it stays in view however many attributes there are. */}
          <AddAttributeForm objectId={object.id} emit={emit} />
          <ol className="stc-panel-list">
            {object.attributes.map((a) => (
              <li key={a.id}>
                <button type="button" className="stc-link" onClick={() => select({ kind: 'attribute', id: a.id })}>
                  {a.name}
                </button>
                <span className="stc-row-type">{typeLabel(a)}</span>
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
              setAdded({ on: object.id, to: parent, known: new Set(doc.relationships.map((r) => r.id)) });
              emit(edit.connect(doc, { object: object.id }, { object: parent }));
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
        <Fields defs={moreFields.filter((d) => !d.advanced && d.key !== 'history')} values={object} at={at} onCommit={setField} />
        <TagSuggestions doc={doc} object={object} diagnostics={diagnostics} onAdd={(t) => emit(edit.setField('object', object.id, 'tags', [...(object.tags ?? []), t]))} />
        {notice?.id === object.id && (!notice.split || doc.objects.some((o) => o.id === notice.split && storesKinds(o))) && (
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
          at,
          <>
            <Fields defs={moreFields.filter((d) => d.advanced)} values={object} at={at} onCommit={setField} />
            <PhysicalizationEditor target={object.id} at={`${at}/physicalization`} value={phys} patterns={patterns} patternRequired defaultPattern={byDefault === '1:1' ? undefined : byDefault} fixedPattern={via && '1:1'}
              example={OBJECT_PARAMS_EXAMPLE}
              // Only for another pattern, which can bring the root's history to a kind: params may be unchecked JSON.
              emit={(ops) => (ops.some((o) => o.op === 'setPhysicalization' && o.physicalization?.pattern !== phys?.pattern) ? emitKeeping : emit)(ops)}
              form={(setParams) => <ObjectParamsForm key={object.id} object={object} at={`${at}/physicalization/params`} via={via} onChange={setParams} />}
            >
              {via && (
                <p className="stc-muted">
                  Stored with{' '}
                  <button type="button" className="stc-link" onClick={() => select({ kind: 'object', id: root.id })}>
                    {root.name}
                  </button>{' '}
                  ({storedAs(via)}).{parent ? ` Its table links to ${parent.name}'s.` : ''}
                  {via === 'subtype.rollup' ? ` Only its column names can be changed here. Its history follows ${root.name}'s Keep history setting.` : ''}
                </p>
              )}
              {ownPattern && phys && (
                <div className="stc-field-warning" role="note">
                  {/* An error is said at the pattern itself, when that is shown. */}
                  {(ownPattern.severity !== 'error' || via) && problemText(doc, ownPattern)}{' '}
                  <button
                    type="button"
                    onClick={() => emit(isKind ? edit.toOneToOne(object.id, phys) : (ownPattern.fixes![0]!.ops as ModelOpBatch))}
                  >
                    {via ? `Reset to stored with ${root.name}` : 'Reset to its own table'}
                  </button>
                </div>
              )}
            </PhysicalizationEditor>
          </>,
          ownPattern !== undefined,
        )}
      </aside>
    );
  }

  if (owner && attribute) {
    const vvls: Options = [
      ...doc.vvls.map((v) => [v.id, v.name] as const),
      ...doc.imports.flatMap((i) => i.vvls.map((v) => [`${i.model}:${v}`, `${i.model}:${v}`] as const)),
    ];
    const newList = () => {
      const { ref, ops } = edit.newCodeList(doc, attribute);
      addCodeList(ref, ops);
    };
    // A button, not a choice in the list: arrow keys commit each choice they pass, which would create lists by accident.
    // Required is the stored `nullable` the other way round. Unset, a key attribute is required and any other is not.
    const inKey = attribute.keyRole === 'primary';
    const required = !(attribute.nullable ?? !inKey);
    const fields = attributeFields(vvls)
      .filter((d) => appliesTo(d.key, attribute.logicalType))
      .map((d) => (d.key === 'vvlRef' ? { ...d, action: { label: 'New code list…', run: newList } } : d.key === 'nullable' && inKey && required ? { ...d, disabled: true, help: 'Part of the key, so always required.' } : d));
    const at = `/objects/${doc.objects.indexOf(owner)}/attributes/${owner.attributes.indexOf(attribute)}`;
    const setField = (k: string, v: unknown) =>
      emit(k === 'logicalType' ? edit.setType(attribute, v as LogicalType) : edit.setField('attribute', attribute.id, k, k === 'nullable' && v && !inKey ? false : k === 'nullable' ? undefined : v));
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
        <Fields defs={fields.filter((d) => !d.advanced)} values={{ ...attribute, nullable: required }} at={at} onCommit={setField} />
        {advancedSection(
          at,
          <Fields defs={fields.filter((d) => d.advanced)} values={attribute} at={at} onCommit={setField} />,
        )}
      </aside>
    );
  }

  if (rel) {
    const objects: Options = doc.objects.map((o) => [o.id, o.name] as const);
    const at = `/relationships/${doc.relationships.indexOf(rel)}`;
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
        <Fields defs={relationshipFields(objects)} values={rel} at={at} onCommit={(k, v) => emit(edit.setField('relationship', rel.id, k, v))} />
        <KeysSection doc={doc} rel={rel} fk={fk} select={select} emit={emit} />
        {advancedSection(
          at,
          <PhysicalizationEditor target={rel.id} at={`${at}/physicalization`} value={rel.physicalization} patterns={['bridge']} patternRequired={false} example={RELATIONSHIP_PARAMS_EXAMPLE}
            emit={emit}
            form={(setParams) => <RelationshipParamsForm key={rel.id} rel={rel} at={`${at}/physicalization/params`} fk={fk} onChange={setParams} />}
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
