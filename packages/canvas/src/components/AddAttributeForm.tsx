import { useEffect, useId, useRef, useState } from 'react';
import type { LogicalType, ModelOpBatch } from '@stc/schema';
import * as edit from '../edit/ops.js';

const EMPTY = { name: '', type: 'string' as LogicalType, precision: String(edit.DECIMAL_DEFAULT.precision), scale: String(edit.DECIMAL_DEFAULT.scale) };

export interface AddAttributeFormProps {
  objectId: string;
  /** Resolves to false when the host refused the attributes; the text then comes back to correct. */
  emit(ops: ModelOpBatch): void | Promise<boolean>;
  /** Set for the row on the box: it takes the focus once `ready` (the box is visible) and closes when left empty. */
  row?: { objectName: string; ready: boolean; onClose(refocus: boolean): void };
}

/** Names (one per line, with the #215 shorthand) and type of new attributes. The draft is its own, so it never carries over to another object. */
export function AddAttributeForm({ objectId, emit, row }: AddAttributeFormProps) {
  const helpId = useId();
  const nameRef = useRef<HTMLTextAreaElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [draft, setDraft] = useState(EMPTY);
  const { name, type, precision, scale } = draft;
  const label = (what: string) => (row ? `New attribute of ${row.objectName}: ${what}` : `New attribute ${what}`);
  const ready = row?.ready;
  useEffect(() => {
    // Not when the user is already typing somewhere else.
    if (ready !== undefined && !document.activeElement?.closest('input, textarea, select')) nameRef.current?.focus({ preventScroll: true });
  }, [ready]);
  const add = () => {
    const typed = edit.parseAttributes(name);
    setProblems(typed.problems);
    if (typed.problems.length) return; // keep the text to correct
    if (!typed.attributes.length) return row?.onClose(true);
    // The dropdown's type and size are for the lines that give no type.
    const size = type === 'decimal' ? { precision: Number(precision), scale: Number(scale) } : {};
    const sent = emit(typed.attributes.flatMap((a) => edit.addAttribute(objectId, a.name, a.logicalType ?? type, a.logicalType ? a.fields : { ...size, ...a.fields })) as ModelOpBatch);
    void sent?.then((ok) => ok || setDraft((d) => (d.name ? d : draft)));
    setDraft(EMPTY);
    if (row) nameRef.current?.focus();
  };
  return (
    <form
      className={`stc-inline-form stc-add-attribute${row ? ' stc-add-row nodrag nopan' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        add();
      }}
      onKeyDown={(e) => {
        if (row && e.key === 'Escape') {
          e.stopPropagation(); // closes the row only, not the properties panel
          return row.onClose(true);
        }
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        e.currentTarget.requestSubmit();
      }}
      onBlur={(e) => {
        // activeElement stays in the form when only the window loses the focus.
        const inside = [e.relatedTarget, document.activeElement].some((x) => e.currentTarget.contains(x));
        if (!row || name.trim() || inside) return;
        // Closing narrows the box, so a press on its ⋯ button must end first, or the button moves from under the pointer.
        if (document.querySelector(':active')) window.addEventListener('pointerup', () => setTimeout(() => row.onClose(false)), { once: true });
        else row.onClose(false);
      }}
    >
      <textarea
        ref={nameRef}
        aria-label={label('name')}
        aria-describedby={helpId}
        aria-invalid={problems.length > 0}
        placeholder={row ? 'Name, or name: type' : 'Attribute name (Shift+Enter: another line)'}
        rows={1}
        value={name}
        onChange={(e) => {
          setDraft({ ...draft, name: e.target.value });
          setProblems([]);
        }}
      />
      <select aria-label={label('type')} value={type} onChange={(e) => setDraft({ ...draft, type: e.target.value as LogicalType })}>
        {edit.LOGICAL_TYPES.map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      {type === 'decimal' && (
        <>
          <input aria-label={label('precision')} type="number" min={1} required value={precision} onChange={(e) => setDraft({ ...draft, precision: e.target.value })} />
          <input aria-label={label('scale')} type="number" min={0} required value={scale} onChange={(e) => setDraft({ ...draft, scale: e.target.value })} />
        </>
      )}
      {!row && <button type="submit">Add attribute</button>}
      <p id={helpId} className={row ? 'stc-sr-only' : 'stc-muted'}>
        <code>due_date: date</code> sets the type, <code>loan_number*</code> a key.{row && ' Enter adds it, Shift+Enter starts another line, Escape closes.'}
      </p>
      {problems.length > 0 && (
        <div className="stc-field-error" role="alert">
          {problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
    </form>
  );
}
