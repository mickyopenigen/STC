// VVL manager: lists the model's VVLs ("code lists" on screen, #206) and their usage, and emits VVL ops. It renders from
// `doc` (and the host-resolved imported VVLs) only; every change goes to the host as one op batch.
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { vvlKey, vvlUsage, type SourceLocation, type VvlUseElsewhere } from '@stc/core/query';
import type { ModelDoc, ModelOp, Vvl } from '@stc/schema';
import { addVvlValue, addVvlValues, setField, splitValue } from '../edit/ops.js';
import type { ImportedVvl } from '../protocol.js';

export interface VvlManagerProps {
  doc: ModelDoc;
  /** False while the document has errors the host would reject edits for; then nothing is editable. */
  editable: boolean;
  /** Resolves to false when the host refused the change; typed text then comes back to correct. */
  emit(ops: ModelOp[]): void | Promise<boolean>;
  goTo(location: SourceLocation): void;
  /** Imported VVLs as the host resolved them; an import not listed here shows as not found. */
  imported?: readonly ImportedVvl[];
  /** Where other registered models use this model's lists, as the host found them. */
  usesElsewhere?: readonly VvlUseElsewhere[];
  /** Scrolls to and highlights this VVL (a vvlRef), with the cursor in its code box when `typing`; a new object scrolls again. */
  focus?: { ref: string; typing?: boolean };
}

/** Commits a text field on Enter or blur when its value changed; Escape restores it. Shift+Enter starts a new line in a textarea. */
function commitProps(initial: string, commit: (value: string) => void) {
  return {
    defaultValue: initial,
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.currentTarget.blur();
      }
      if (e.key === 'Escape') {
        e.currentTarget.value = initial;
        e.currentTarget.blur();
      }
    },
    onBlur: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      const v = e.currentTarget.value.trim();
      if (v !== initial) commit(v);
    },
  };
}

/** Reads the named fields of a submitted form and resets it. */
function submitted(e: FormEvent<HTMLFormElement>, ...names: string[]): string[] {
  e.preventDefault();
  const form = e.currentTarget;
  const values = names.map((n) => String(new FormData(form).get(n) ?? '').trim());
  form.reset();
  return values;
}

/** Empties a form whose batch was sent. A refused batch puts the text back, unless the user is already typing the next one. */
function clearSent(form: HTMLFormElement, sent: void | Promise<boolean>) {
  const boxes = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')];
  const typed = boxes.map((b) => b.value);
  form.reset();
  void sent?.then((ok) => {
    if (!ok && boxes.every((b) => !b.value)) boxes.forEach((b, i) => (b.value = typed[i]!));
  });
}

/** One box for many values: a paste is one batch, so one undo step. Says which lines it left out. */
function PasteValues({ vvl, emit }: { vvl: Vvl; emit: VvlManagerProps['emit'] }) {
  const [skipped, setSkipped] = useState<string[]>([]);
  return (
    <form
      className="stc-field"
      onSubmit={(e) => {
        e.preventDefault();
        const r = addVvlValues(vvl, String(new FormData(e.currentTarget).get('lines') ?? ''));
        setSkipped(r.skipped);
        if (!r.ops.length) return; // nothing added: keep the text to correct
        clearSent(e.currentTarget, emit(r.ops));
      }}
    >
      <label>
        Add several values, one per line
        <textarea name="lines" aria-label={`Several values for ${vvl.name}, one per line`} className="stc-vvl-paste" placeholder={'CODE - Label\nCODE - Label'} required />
      </label>
      <span className="stc-muted">Rows copied from a spreadsheet work too: code, label, description.</span>
      <button type="submit">Add values</button>
      <div className="stc-field-warning" role="status">
        {skipped.length > 0 && `Skipped: ${skipped.join(', ')}.`}
      </div>
    </form>
  );
}

/** Attaches a list to an attribute picked by object, then name (a model can hold 10,000 attributes). */
function AttachList({ doc, name, vvlRef, listName, emit }: { doc: ModelDoc; name: string; vvlRef: string; listName(ref: string): string; emit: VvlManagerProps['emit'] }) {
  const [objectId, setObjectId] = useState('');
  const [attributeId, setAttributeId] = useState('');
  const key = vvlKey(doc.model.id, vvlRef);
  const free = doc.objects.find((o) => o.id === objectId)?.attributes.filter((a) => !a.vvlRef || vvlKey(doc.model.id, a.vvlRef) !== key) ?? [];
  const picked = free.find((a) => a.id === attributeId);
  return (
    <>
      <div className="stc-inline-form stc-vvl-attach" role="group" aria-label={`Attach ${name} to an attribute`}>
        <select aria-label={`Object to attach ${name} to`} value={objectId} onChange={(e) => (setObjectId(e.target.value), setAttributeId(''))}>
          <option value="">Object…</option>
          {doc.objects.map(
            (o) =>
              o.attributes.length > 0 && (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ),
          )}
        </select>
        <select aria-label={`Attribute to attach ${name} to`} value={picked?.id ?? ''} disabled={!free.length} onChange={(e) => setAttributeId(e.target.value)}>
          <option value="">{objectId && !free.length ? 'All use this list' : 'Attribute…'}</option>
          {free.map((a) => (
            <option key={a.id} value={a.id}>
              {a.vvlRef ? `${a.name} (uses ${listName(a.vvlRef)})` : a.name}
            </option>
          ))}
        </select>
        <button type="button" disabled={!picked} onClick={() => picked && emit(setField('attribute', picked.id, 'vvlRef', vvlRef))}>
          {picked?.vvlRef ? 'Replace list' : 'Attach'}
        </button>
      </div>
      <div className="stc-field-warning" role="status">
        {picked?.vvlRef && `${picked.name} already uses the list ${listName(picked.vvlRef)}. Replace list switches it to ${name}.`}
      </div>
    </>
  );
}

const elsewhereLabel = (u: VvlUseElsewhere) => (u.attributeName ? `${u.objectName} › ${u.attributeName} in ${u.modelName}` : `the imports of ${u.modelName}`);

/** Deletes an unused list; while something uses it, says what instead (core refuses only for uses in this model). */
function DeleteList({ name, usedBy, importOnly, onDelete }: { name: string; usedBy: string[]; importOnly: boolean; onDelete(): void }) {
  const [refused, setRefused] = useState(false);
  const more = usedBy.length - 10;
  return (
    <>
      <button type="button" aria-label={`Delete list ${name}`} onClick={() => (usedBy.length ? setRefused(true) : onDelete())}>
        Delete list
      </button>
      <div className="stc-field-error" role="alert">
        {refused &&
          usedBy.length > 0 &&
          `Not deleted: ${name} is used by ${usedBy.slice(0, 10).join(', ')}${more > 0 ? ` and ${more} more` : ''}. In the properties of each attribute, choose another list or (none) first.${importOnly ? ' For an import, open it from Used by and take the list out there.' : ''}`}
      </div>
    </>
  );
}

export function VvlManager({ doc, editable, emit, goTo, imported = [], usesElsewhere = [], focus }: VvlManagerProps) {
  const usage = useMemo(() => vvlUsage(doc), [doc]);
  const objectName = (id: string) => doc.objects.find((o) => o.id === id)?.name ?? id;
  const attrName = (oid: string, aid: string) => doc.objects.find((o) => o.id === oid)?.attributes.find((a) => a.id === aid)?.name ?? aid;
  const listName = (ref: string) => doc.vvls.find((v) => vvlKey(doc.model.id, v.id) === vvlKey(doc.model.id, ref))?.name ?? imported.find((v) => v.ref === ref)?.vvl.name ?? ref;
  const focusKey = focus && vvlKey(doc.model.id, focus.ref);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = [...(panel.current?.querySelectorAll<HTMLElement>('[data-vvl]') ?? [])].find((e) => e.dataset.vvl === focusKey);
    el?.scrollIntoView?.({ block: 'nearest' }); // jsdom has no scrollIntoView
    ((focus?.typing && el?.querySelector<HTMLElement>('input[name="code"]')) || el)?.focus();
  }, [focus]); // only a new focus request scrolls, not every re-render
  // Each added value pushes the boxes being typed in further down.
  useEffect(() => {
    const form = document.activeElement?.closest('.stc-vvl-add');
    if (panel.current?.contains(form ?? null)) form!.scrollIntoView?.({ block: 'nearest' });
  }, [doc]);

  /** One VVL: local ones are editable when `canEdit`; an imported one is read-only and links to its model. */
  const section = (v: Vvl, ref: string, canEdit: boolean, source?: ImportedVvl) => {
    const key = vvlKey(doc.model.id, ref);
    const uses = usage.get(key) ?? [];
    const elsewhere = source ? [] : usesElsewhere.filter((u) => u.vvlId === v.id);
    return (
      <section
        key={key}
        data-vvl={key}
        tabIndex={-1}
        className={key === focusKey ? 'stc-vvl stc-vvl-focus' : 'stc-vvl'}
        aria-label={source ? `Code list ${v.name} from ${source.modelName} (read-only)` : `Code list ${v.name}`}
      >
        <h3>
          {canEdit ? (
            <input
              key={v.name}
              className="stc-vvl-name"
              aria-label={`Name of code list ${v.name}`}
              {...commitProps(v.name, (name) => name && emit([{ op: 'updateVvl', id: v.id, set: { name } }]))}
            />
          ) : (
            v.name
          )}
        </h3>
        {v.description && <p>{v.description}</p>}
        {source && (
          <p>
            <button
              type="button"
              className="stc-link"
              onClick={() => goTo({ file: 'model', modelId: ref.slice(0, ref.indexOf(':')), id: v.id, path: source.path })}
            >
              Defined in {source.modelName}
            </button>{' '}
            <span className="stc-muted">(change it there)</span>
          </p>
        )}
        {v.values.length === 0 && <p className="stc-muted">{canEdit ? 'No values yet. Type a code, Tab, a label, Tab, a description, then Enter for the next one.' : 'No values yet.'}</p>}
        {v.values.length > 0 && (
          <table className="stc-vvl-values" aria-label={`Allowed values of ${v.name}`}>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Label</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {v.values.map((val) => {
                const deprecated = val.status === 'deprecated';
                const text = (key: 'label' | 'description') =>
                  commitProps(val[key] ?? '', (t) => emit([{ op: 'updateVvlValue', vvlId: v.id, code: val.code, ...(t ? { set: { [key]: t } } : { unset: [key] }) }]));
                return (
                  <Fragment key={val.code}>
                    <tr className={deprecated ? 'stc-deprecated' : undefined}>
                      <td>
                        <code>{val.code}</code>
                      </td>
                      <td>{canEdit ? <input key={val.label ?? ''} aria-label={`Label of ${val.code}`} {...text('label')} /> : val.label}</td>
                      <td>{val.status ?? 'active'}</td>
                    </tr>
                    {(canEdit || val.description) && (
                      <tr className="stc-vvl-more">
                        <td colSpan={canEdit ? 2 : 3}>
                          {canEdit ? (
                            <textarea key={val.description ?? ''} rows={1} placeholder="Description" aria-label={`Description of ${val.code}`} {...text('description')} />
                          ) : (
                            val.description
                          )}
                        </td>
                        {canEdit && (
                          <td>
                            {!deprecated && (
                              <button type="button" onClick={() => emit([{ op: 'deprecateVvlValue', vvlId: v.id, code: val.code }])} aria-label={`Deprecate ${val.code}`}>
                                Deprecate
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        {canEdit && (
          <form
            className="stc-inline-form stc-vvl-add"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const box = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
              const row = splitValue(box('code').value); // a spreadsheet row pasted into the code box brings its label and description
              if (row.code) clearSent(form, emit([addVvlValue(v.id, row.code, box('label').value.trim() || row.label, box('description').value.trim() || row.description)]));
              box('code').focus();
            }}
          >
            <input name="code" aria-label={`New code for ${v.name}`} placeholder="Code" required />
            <input name="label" aria-label={`New label for ${v.name}`} placeholder="Label" />
            <input name="description" aria-label={`New description for ${v.name}`} placeholder="Description" />
            <button type="submit">Add value</button>
          </form>
        )}
        {canEdit && <PasteValues vvl={v} emit={emit} />}
        <h4>Used by</h4>
        {uses.length + elsewhere.length === 0 ? (
          <p className="stc-muted">Not used by any attribute in this model.</p>
        ) : (
          <ul aria-label={`Uses of ${v.name}`}>
            {uses.map((u) => (
              <li key={u.path}>
                <button type="button" className="stc-link" onClick={() => goTo({ file: 'model', modelId: u.modelId, id: u.attributeId, path: u.path })}>
                  {objectName(u.objectId)} › {attrName(u.objectId, u.attributeId)}
                </button>
              </li>
            ))}
            {elsewhere.map((u) => (
              <li key={`${u.modelId}${u.path}`}>
                <button type="button" className="stc-link" onClick={() => goTo({ file: 'model', modelId: u.modelId, id: v.id, path: u.path })}>
                  {elsewhereLabel(u)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {editable && <AttachList doc={doc} name={v.name} vvlRef={ref} listName={listName} emit={emit} />}
        {canEdit && (
          <DeleteList
            name={v.name}
            usedBy={[...uses.map((u) => `${objectName(u.objectId)} › ${attrName(u.objectId, u.attributeId)}`), ...elsewhere.map(elsewhereLabel)]}
            importOnly={elsewhere.some((u) => !u.attributeName)}
            onDelete={() => {
              emit([{ op: 'removeVvl', id: v.id }]);
              panel.current?.focus(); // the button goes with the list; keep keyboard focus in the panel
            }}
          />
        )}
      </section>
    );
  };

  return (
    <aside ref={panel} tabIndex={-1} className="stc-panel" aria-label="Code lists">
      <h2>Code lists</h2>
      <p className="stc-muted">Allowed values for an attribute; can become a CHECK constraint in the DDL.</p>
      {editable && (
        <form
          className="stc-inline-form"
          onSubmit={(e) => {
            const [name] = submitted(e, 'name');
            if (name) emit([{ op: 'addVvl', name }]);
          }}
        >
          <input name="name" aria-label="New code list name" placeholder="New code list name" required />
          <button type="submit">Add code list</button>
        </form>
      )}
      {doc.vvls.length === 0 && <p className="stc-muted">This model defines no code lists.</p>}
      {doc.vvls.map((v) => section(v, v.id, editable))}
      {doc.imports.some((i) => i.vvls.length > 0) && (
        <div role="group" aria-label="Imported code lists">
          <h3>Imported from other models (read-only)</h3>
          {doc.imports.flatMap((i) =>
            i.vvls.map((id) => {
              const ref = `${i.model}:${id}`;
              const found = imported.find((x) => x.ref === ref);
              if (found) return section(found.vvl, ref, false, found);
              const key = vvlKey(doc.model.id, ref);
              return (
                <section key={key} data-vvl={key} tabIndex={-1} className={key === focusKey ? 'stc-vvl stc-vvl-focus' : 'stc-vvl'} aria-label={`Code list ${ref} (not found)`}>
                  <h3>
                    <code>{ref}</code>
                  </h3>
                  <p className="stc-muted">Not found: STC cannot find this list in a model {i.model} in the workspace, so its values cannot be shown.</p>
                </section>
              );
            }),
          )}
        </div>
      )}
    </aside>
  );
}
