// Properties and physicalization side panel for the selected object, attribute or relationship. It reads
// the model from props and emits one op batch per commit; it never changes the model itself.
import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { fkMappings, type FkMapping } from '@stc/core/query';
import type { Layer, LogicalType, ModelDoc, ModelOpBatch, ObjectPhysicalization, Relationship, RelationshipPhysicalization } from '@stc/schema';
import * as edit from '../edit/ops.js';
import { holderText, pairLine } from '../view/keys.js';
import type { Selection } from './context.js';

type Options = readonly (readonly [value: string, label: string])[];
type FieldKind = 'text' | 'longtext' | 'number' | 'scalar' | 'bool' | 'list' | 'json' | { options: Options };

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  /** Label of the empty choice in a select; empty unsets the field. */
  unsetLabel?: string;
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
  { key: 'grain', label: 'Grain', kind: 'longtext' },
  { key: 'volumeEstimate', label: 'Volume estimate', kind: 'number' },
  { key: 'temporalPattern', label: 'Temporal pattern', kind: opts(['snapshot', 'scd2', 'event']) },
  { key: 'realizes', label: 'Realizes (object refs)', kind: 'list' },
  {
    key: 'supertype',
    label: 'Supertype',
    kind: { options: supertypes },
    unsetLabel: '(none)',
    help: "This object is a subtype of that one. The supertype's physicalization pattern decides whether they share a table.",
  },
  {
    key: 'rules',
    label: 'Rules (JSON)',
    kind: 'json',
    example: [{ name: 'Principal is positive', expr: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } } }],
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
  { key: 'vvlRef', label: 'Valid value list', kind: { options: vvls }, unsetLabel: '(none)' },
  { key: 'businessName', label: 'Business name', kind: 'text' },
  { key: 'description', label: 'Description', kind: 'longtext' },
  { key: 'synonyms', label: 'Synonyms', kind: 'list' },
  { key: 'min', label: 'Min', kind: 'scalar' },
  { key: 'max', label: 'Max', kind: 'scalar' },
  { key: 'pattern', label: 'Pattern (regex)', kind: 'text' },
  { key: 'unique', label: 'Unique', kind: 'bool' },
  { key: 'default', label: 'Default', kind: 'scalar' },
  { key: 'distribution', label: 'Distribution hints (JSON)', kind: 'json', example: { nullRate: 0.05, cardinality: 1000 } },
  { key: 'applicableWhen', label: 'Applicable when (JSON)', kind: 'json', example: { op: 'eq', left: { attr: 'att_product_type' }, right: { value: 'MORTGAGE' } } },
  { key: 'derivation', label: 'Derivation (JSON)', kind: 'json', example: { op: 'gt', left: { attr: 'att_interest_rate' }, right: { value: 0 } } },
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
  { key: 'cardinality', label: 'Cardinality', kind: opts(['1:1', '1:N', 'M:N']), required: true },
  { key: 'fromOptional', label: 'From optional (a from need not have a to)', kind: 'bool', unsetLabel: '(unspecified)' },
  { key: 'toOptional', label: 'To optional (a to need not have a from)', kind: 'bool', unsetLabel: '(unspecified)' },
];

// Worked examples use the retail-lending Loan's ids (test/edit.test.tsx applies each one with core).
const OBJECT_PARAMS_EXAMPLE = { partitionBy: ['att_maturity_date'], columns: [{ attr: 'att_loan_id', physicalName: 'loan_no' }] };
const RELATIONSHIP_PARAMS_EXAMPLE = { fkReferences: 'businessKey' };

/** Field key -> its label in this panel, for naming a field in plain words (rejected-change banner). */
export const FIELD_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  [...objectFields([]), ...attributeFields([]), ...relationshipFields([])].map((d) => [d.key, d.label.replace(/ \(.*\)$/, '')]),
);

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
      return { value: t.split(',').map((s) => s.trim()).filter(Boolean) };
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
    input = <input id={id} key={shown} defaultValue={shown} onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
  }
  return (
    <div className="stc-field">
      <label htmlFor={id}>{def.label}</label>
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

/** Pattern plus params (JSON). Objects need a pattern; a relationship with neither uses the default (D61). */
function PhysicalizationEditor({
  target,
  value,
  patterns,
  patternRequired,
  example,
  emit,
  children,
}: {
  target: string;
  value: ObjectPhysicalization | RelationshipPhysicalization | undefined;
  patterns: readonly string[];
  patternRequired: boolean;
  example: unknown;
  emit(ops: ModelOpBatch): void;
  /** Pattern-specific notes and fields, shown under the pattern. */
  children?: ReactNode;
}) {
  const pattern = value?.pattern;
  const set = (p: unknown, params: unknown) => {
    // history (D68) rides along with any pattern or params edit.
    const keep = value && 'history' in value && value.history ? { history: true } : {};
    const next = { ...keep, ...(p !== undefined ? { pattern: p } : {}), ...(params !== undefined ? { params } : {}) };
    const empty = patternRequired ? p === undefined : !Object.keys(next).length;
    emit(edit.setPhysicalization(target, empty ? null : (next as ObjectPhysicalization)));
  };
  return (
    <section className="stc-panel-section" aria-label="Physicalization">
      <h3>Physicalization</h3>
      <Field def={{ key: 'pattern', label: 'Pattern', kind: opts(patterns), unsetLabel: patternRequired ? '(none)' : 'default (bridge for M:N, FK otherwise)' }} value={pattern} onCommit={(p) => set(p, value?.params)} />
      {children}
      {(pattern !== undefined || !patternRequired) && (
        <Field def={{ key: 'params', label: 'Parameters (JSON)', kind: 'json', example }} value={value?.params} onCommit={(params) => set(pattern, params)} />
      )}
    </section>
  );
}

/** How the relationship becomes FK columns (#145): who holds the FK, each column pair, and a direction swap. */
function KeysSection({ doc, rel, fk, select, emit }: { doc: ModelDoc; rel: Relationship; fk: FkMapping | undefined; select(s: Selection): void; emit(ops: ModelOpBatch): void }) {
  const noteId = useId();
  const declarers = edit.fkDeclarers(doc, rel.id);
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
      <button type="button" disabled={declarers.length > 0} aria-describedby={declarers.length ? noteId : undefined} onClick={() => emit(edit.swapDirection(rel))}>
        Swap direction
      </button>
      {declarers.length > 0 && (
        <p id={noteId} className="stc-muted">
          Swap direction is off while {declarers.map((a) => a.name).join(', ')} {declarers.length === 1 ? 'is' : 'are'} declared as this relationship&apos;s FK column. Clear
          that first.
        </p>
      )}
    </section>
  );
}

export interface PropertiesPanelProps {
  doc: ModelDoc;
  selection: Selection;
  select(s: Selection): void;
  emit(ops: ModelOpBatch): void;
}

export function PropertiesPanel({ doc, selection, select, emit }: PropertiesPanelProps) {
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<LogicalType>('string');
  const [newPrecision, setNewPrecision] = useState(String(edit.DECIMAL_DEFAULT.precision));
  const [newScale, setNewScale] = useState(String(edit.DECIMAL_DEFAULT.scale));
  const object = selection?.kind === 'object' ? doc.objects.find((o) => o.id === selection.id) : undefined;
  const owner = selection?.kind === 'attribute' ? doc.objects.find((o) => o.attributes.some((a) => a.id === selection.id)) : undefined;
  const attribute = owner?.attributes.find((a) => a.id === selection!.id);
  const rel = selection?.kind === 'relationship' ? doc.relationships.find((r) => r.id === selection.id) : undefined;
  // A physicalize run: only per model or relationship change, not per render (drags re-render the popover).
  const fk = useMemo(() => (rel ? fkMappings(doc).get(rel.id) : undefined), [doc, rel]);

  if (object) {
    const addAttribute = (e: FormEvent) => {
      e.preventDefault();
      if (!newName.trim()) return;
      // Bad numbers go through as-is: core rejects them and the banner names the field.
      emit(edit.addAttribute(object.id, newName.trim(), newType, newType === 'decimal' ? { precision: Number(newPrecision), scale: Number(newScale) } : undefined));
      setNewName('');
    };
    const toggleLayer = (l: Layer, on: boolean) => {
      const layers = (['conceptual', 'logical'] as const).filter((x) => (x === l ? on : object.layers.includes(x)));
      if (layers.length) emit(edit.setLayers(object.id, layers as [Layer, ...Layer[]]));
    };
    const n = object.attributes.length;
    const phys = object.physicalization;
    // Subtype patterns only for a supertype; a subtype its supertype's subtype.* pattern realizes gets only 1:1 (#147, SPEC Subtypes).
    const sup = doc.objects.find((o) => o.id === object.supertype);
    const via = sup?.layers.includes('logical') && sup.physicalization?.pattern.startsWith('subtype.') ? sup.physicalization.pattern : undefined;
    const patterns = via ? ['1:1'] : doc.objects.some((o) => o.supertype === object.id) ? ['1:1', 'subtype.rollup', 'subtype.split'] : ['1:1'];
    return (
      <aside className="stc-panel" aria-label={`Properties of object ${object.name}`}>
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
        <Fields defs={objectFields(supertypeOptions(doc, object.id))} values={object} onCommit={(k, v) => emit(edit.setField('object', object.id, k, v))} />
        {/* Read-only: the key is set per attribute (Key: Primary), D67. */}
        <p className="stc-field">
          Key: {object.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.name).join(', ') || '(none: set Key to Primary on an attribute)'}
        </p>
        <fieldset className="stc-field">
          <legend>Layers</legend>
          {(['conceptual', 'logical'] as const).map((l) => (
            <label key={l}>
              <input type="checkbox" checked={object.layers.includes(l)} onChange={(e) => toggleLayer(l, e.target.checked)} /> {l}
            </label>
          ))}
        </fieldset>
        <section className="stc-panel-section" aria-label="Attributes">
          <h3>Attributes</h3>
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
          <form className="stc-inline-form" onSubmit={addAttribute}>
            <input aria-label="New attribute name" placeholder="Attribute name" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <select aria-label="New attribute type" value={newType} onChange={(e) => setNewType(e.target.value as LogicalType)}>
              {edit.LOGICAL_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            {newType === 'decimal' && (
              <>
                <input aria-label="New attribute precision" type="number" min={1} value={newPrecision} onChange={(e) => setNewPrecision(e.target.value)} />
                <input aria-label="New attribute scale" type="number" min={0} value={newScale} onChange={(e) => setNewScale(e.target.value)} />
              </>
            )}
            <button type="submit">Add attribute</button>
          </form>
        </section>
        <section className="stc-panel-section" aria-label="Relationships">
          <h3>Relationships</h3>
          <ul className="stc-panel-list">
            {doc.relationships
              .filter((r) => r.from === object.id || r.to === object.id)
              .map((r) => (
                <li key={r.id}>
                  <button type="button" className="stc-link" onClick={() => select({ kind: 'relationship', id: r.id })}>
                    {r.name}
                  </button>
                </li>
              ))}
          </ul>
          {/* The keyboard path for drag-to-connect: same ops as dragging this object onto the chosen one. */}
          <form
            className="stc-inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              const parent = String(new FormData(e.currentTarget).get('parent') ?? '');
              if (parent) emit(edit.connect(doc, { object: object.id }, { object: parent }));
            }}
          >
            <select name="parent" aria-label={`Object ${object.name} references`}>
              {doc.objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <button type="submit">Add relationship</button>
          </form>
        </section>
        <PhysicalizationEditor target={object.id} value={phys} patterns={patterns} patternRequired example={OBJECT_PARAMS_EXAMPLE} emit={emit}>
          {via && (
            <p className="stc-muted">
              Its tables come from {sup!.name}&apos;s {via}, so its pattern can only be 1:1{via === 'subtype.rollup' ? ' and only params.columns apply' : ''}.
            </p>
          )}
          {/* shortcut: 1:1 only until #155 physicalizes history under subtype patterns; #156 owns the full switch. */}
          {phys?.pattern === '1:1' && !via && (
            <label className="stc-field">
              <input
                type="checkbox"
                checked={!!phys.history}
                onChange={(e) => {
                  const next = { ...phys, history: true };
                  if (!e.target.checked) delete (next as { history?: boolean }).history;
                  emit(edit.setPhysicalization(object.id, next));
                }}
              />{' '}
              Keep history (versions)
            </label>
          )}
          {phys?.pattern === 'subtype.rollup' && (
            <Field
              def={{ key: 'discriminatorColumn', label: 'Discriminator column', kind: 'text', help: "Names the column that holds each row's subtype; empty uses the default." }}
              value={phys.params?.discriminatorColumn}
              onCommit={(v) => {
                const params = { ...phys.params, discriminatorColumn: v as string | undefined };
                if (v === undefined) delete params.discriminatorColumn;
                emit(edit.setPhysicalization(object.id, { pattern: phys.pattern, ...(Object.keys(params).length ? { params } : {}) }));
              }}
            />
          )}
        </PhysicalizationEditor>
      </aside>
    );
  }

  if (owner && attribute) {
    const vvls: Options = [
      ...doc.vvls.map((v) => [v.id, v.name] as const),
      ...doc.imports.flatMap((i) => i.vvls.map((v) => [`${i.model}:${v}`, `${i.model}:${v}`] as const)),
    ];
    return (
      <aside className="stc-panel" aria-label={`Properties of attribute ${attribute.name}`}>
        <h2>{attribute.name}</h2>
        <button type="button" className="stc-link" onClick={() => select({ kind: 'object', id: owner.id })}>
          Back to {owner.name}
        </button>{' '}
        <button
          type="button"
          onClick={() => {
            emit(edit.removeAttribute(doc, attribute.id));
            select({ kind: 'object', id: owner.id });
          }}
        >
          Delete attribute
        </button>
        <Fields
          defs={attributeFields(vvls).filter((d) => appliesTo(d.key, attribute.logicalType))}
          values={attribute}
          onCommit={(k, v) => emit(k === 'logicalType' ? edit.setType(attribute, v as LogicalType) : edit.setField('attribute', attribute.id, k, v))}
        />
      </aside>
    );
  }

  if (rel) {
    const objects: Options = doc.objects.map((o) => [o.id, o.name] as const);
    return (
      <aside className="stc-panel" aria-label={`Properties of relationship ${rel.name}`}>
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
        <Fields defs={relationshipFields(objects)} values={rel} onCommit={(k, v) => emit(edit.setField('relationship', rel.id, k, v))} />
        <KeysSection doc={doc} rel={rel} fk={fk} select={select} emit={emit} />
        <PhysicalizationEditor target={rel.id} value={rel.physicalization} patterns={['bridge']} patternRequired={false} example={RELATIONSHIP_PARAMS_EXAMPLE} emit={emit} />
      </aside>
    );
  }

  return (
    <aside className="stc-panel" aria-label="Properties">
      <p className="stc-muted">Select an object, attribute or relationship to edit it.</p>
    </aside>
  );
}
