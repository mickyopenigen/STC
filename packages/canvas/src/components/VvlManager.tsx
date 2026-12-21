// VVL manager: lists the model's valid value lists and their usage, and emits VVL ops. It renders from
// `doc` (and the host-resolved imported VVLs) only; every change goes to the host as one op batch.
import { useEffect, useMemo, useRef, type FormEvent, type KeyboardEvent } from 'react';
import { vvlKey, vvlUsage, type SourceLocation } from '@stc/core/query';
import type { ModelDoc, ModelOp, Vvl } from '@stc/schema';
import type { ImportedVvl } from '../protocol.js';

export interface VvlManagerProps {
  doc: ModelDoc;
  /** False while the document has errors the host would reject edits for; then nothing is editable. */
  editable: boolean;
  emit(ops: ModelOp[]): void;
  goTo(location: SourceLocation): void;
  /** Imported VVLs as the host resolved them; an import not listed here shows as not found. */
  imported?: readonly ImportedVvl[];
  /** Scrolls to and highlights this VVL (a vvlRef); a new object scrolls again. */
  focus?: { ref: string };
}

/** Commits a text field on Enter or blur when its value changed; Escape restores it. */
function commitProps(initial: string, commit: (value: string) => void) {
  return {
    defaultValue: initial,
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') {
        e.currentTarget.value = initial;
        e.currentTarget.blur();
      }
    },
    onBlur: (e: { currentTarget: HTMLInputElement }) => {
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

export function VvlManager({ doc, editable, emit, goTo, imported = [], focus }: VvlManagerProps) {
  const usage = useMemo(() => vvlUsage(doc), [doc]);
  const objectName = (id: string) => doc.objects.find((o) => o.id === id)?.name ?? id;
  const attrName = (oid: string, aid: string) => doc.objects.find((o) => o.id === oid)?.attributes.find((a) => a.id === aid)?.name ?? aid;
  const focusKey = focus && vvlKey(doc.model.id, focus.ref);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = [...(panel.current?.querySelectorAll<HTMLElement>('[data-vvl]') ?? [])].find((e) => e.dataset.vvl === focusKey);
    el?.scrollIntoView?.({ block: 'nearest' }); // jsdom has no scrollIntoView
    el?.focus();
  }, [focus]); // only a new focus request scrolls, not every re-render

  /** One VVL: local ones are editable when `canEdit`; an imported one is read-only and links to its model. */
  const section = (v: Vvl, ref: string, canEdit: boolean, source?: ImportedVvl) => {
    const key = vvlKey(doc.model.id, ref);
    const uses = usage.get(key) ?? [];
    return (
      <section
        key={key}
        data-vvl={key}
        tabIndex={-1}
        className={key === focusKey ? 'stc-vvl stc-vvl-focus' : 'stc-vvl'}
        aria-label={source ? `VVL ${v.name} from ${source.modelName} (read-only)` : `VVL ${v.name}`}
      >
        <h3>
          {canEdit ? (
            <input
              key={v.name}
              className="stc-vvl-name"
              aria-label={`Name of VVL ${v.id}`}
              {...commitProps(v.name, (name) => name && emit([{ op: 'updateVvl', id: v.id, set: { name } }]))}
            />
          ) : (
            v.name
          )}{' '}
          <code className="stc-muted">{ref}</code>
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
        <table className="stc-vvl-values" aria-label={`Allowed values of ${v.name}`}>
          <thead>
            <tr>
              <th scope="col">Code</th>
              <th scope="col">Label</th>
              <th scope="col">Status</th>
              {canEdit && <th scope="col">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {v.values.map((val) => {
              const deprecated = val.status === 'deprecated';
              return (
                <tr key={val.code} className={deprecated ? 'stc-deprecated' : undefined}>
                  <td>
                    <code>{val.code}</code>
                  </td>
                  <td>
                    {canEdit ? (
                      <input
                        key={val.label ?? ''}
                        aria-label={`Label of ${val.code}`}
                        {...commitProps(val.label ?? '', (label) =>
                          emit([label ? { op: 'updateVvlValue', vvlId: v.id, code: val.code, set: { label } } : { op: 'updateVvlValue', vvlId: v.id, code: val.code, unset: ['label'] }]),
                        )}
                      />
                    ) : (
                      val.label
                    )}
                  </td>
                  <td>{val.status ?? 'active'}</td>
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
              );
            })}
          </tbody>
        </table>
        {canEdit && (
          <form
            className="stc-inline-form"
            onSubmit={(e) => {
              const [code, label] = submitted(e, 'code', 'label');
              if (code) emit([{ op: 'addVvlValue', vvlId: v.id, code, ...(label ? { fields: { label } } : {}) }]);
            }}
          >
            <input name="code" aria-label={`New code for ${v.name}`} placeholder="Code" required />
            <input name="label" aria-label={`New label for ${v.name}`} placeholder="Label" />
            <button type="submit">Add value</button>
          </form>
        )}
        <h4>Used by</h4>
        {uses.length === 0 ? (
          <p className="stc-muted">Not used by any attribute.</p>
        ) : (
          <ul aria-label={`Uses of ${v.name}`}>
            {uses.map((u) => (
              <li key={u.path}>
                <button type="button" className="stc-link" onClick={() => goTo({ file: 'model', modelId: u.modelId, id: u.attributeId, path: u.path })}>
                  {objectName(u.objectId)} › {attrName(u.objectId, u.attributeId)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  };

  return (
    <aside ref={panel} className="stc-panel" aria-label="Valid value lists">
      <h2>Valid value lists</h2>
      {editable && (
        <form
          className="stc-inline-form"
          onSubmit={(e) => {
            const [name] = submitted(e, 'name');
            if (name) emit([{ op: 'addVvl', name }]);
          }}
        >
          <input name="name" aria-label="New VVL name" placeholder="New VVL name" required />
          <button type="submit">Add VVL</button>
        </form>
      )}
      {doc.vvls.length === 0 && <p className="stc-muted">This model defines no valid value lists.</p>}
      {doc.vvls.map((v) => section(v, v.id, editable))}
      {doc.imports.some((i) => i.vvls.length > 0) && (
        <div role="group" aria-label="Imported VVLs">
          <h3>Imported from other models (read-only)</h3>
          {doc.imports.flatMap((i) =>
            i.vvls.map((id) => {
              const ref = `${i.model}:${id}`;
              const found = imported.find((x) => x.ref === ref);
              if (found) return section(found.vvl, ref, false, found);
              const key = vvlKey(doc.model.id, ref);
              return (
                <section key={key} data-vvl={key} tabIndex={-1} className={key === focusKey ? 'stc-vvl stc-vvl-focus' : 'stc-vvl'} aria-label={`VVL ${ref} (not found)`}>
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
