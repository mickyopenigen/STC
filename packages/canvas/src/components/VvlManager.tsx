// VVL manager: lists the model's valid value lists and their usage, and emits VVL ops. It renders from
// `doc` only; every change goes to the host as one op batch.
import { useMemo, type FormEvent, type KeyboardEvent } from 'react';
import { vvlKey, vvlUsage, type SourceLocation } from '@stc/core/query';
import type { ModelDoc, ModelOp } from '@stc/schema';

export interface VvlManagerProps {
  doc: ModelDoc;
  /** False while the document has errors the host would reject edits for; then nothing is editable. */
  editable: boolean;
  emit(ops: ModelOp[]): void;
  goTo(location: SourceLocation): void;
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

export function VvlManager({ doc, editable, emit, goTo }: VvlManagerProps) {
  const usage = useMemo(() => vvlUsage(doc), [doc]);
  const objectName = (id: string) => doc.objects.find((o) => o.id === id)?.name ?? id;
  const attrName = (oid: string, aid: string) => doc.objects.find((o) => o.id === oid)?.attributes.find((a) => a.id === aid)?.name ?? aid;

  return (
    <aside className="stc-panel" aria-label="Valid value lists">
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
      {doc.vvls.map((v) => {
        const uses = usage.get(vvlKey(doc.model.id, v.id)) ?? [];
        return (
          <section key={v.id} className="stc-vvl" aria-label={`VVL ${v.name}`}>
            <h3>
              {editable ? (
                <input
                  key={v.name}
                  className="stc-vvl-name"
                  aria-label={`Name of VVL ${v.id}`}
                  {...commitProps(v.name, (name) => name && emit([{ op: 'updateVvl', id: v.id, set: { name } }]))}
                />
              ) : (
                v.name
              )}{' '}
              <code className="stc-muted">{v.id}</code>
            </h3>
            <table className="stc-vvl-values">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Label</th>
                  <th scope="col">Status</th>
                  {editable && <th scope="col">Actions</th>}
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
                        {editable ? (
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
                      {editable && (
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
            {editable && (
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
                    <button
                      type="button"
                      className="stc-link"
                      onClick={() => goTo({ file: 'model', modelId: u.modelId, id: u.attributeId, path: u.path })}
                    >
                      {objectName(u.objectId)} › {attrName(u.objectId, u.attributeId)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {doc.imports.some((i) => i.vvls.length > 0) && (
        <>
          <h3>Imported (read-only)</h3>
          <ul aria-label="Imported VVLs">
            {doc.imports.flatMap((i) =>
              i.vvls.map((id) => (
                <li key={`${i.model}:${id}`}>
                  <code>
                    {i.model}:{id}
                  </code>{' '}
                  <span className="stc-muted">({usage.get(vvlKey(doc.model.id, `${i.model}:${id}`))?.length ?? 0} uses here)</span>
                </li>
              )),
            )}
          </ul>
        </>
      )}
    </aside>
  );
}
