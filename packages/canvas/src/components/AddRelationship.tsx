import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { ModelDoc, ModelObject } from '@stc/schema';

const norm = (s: string) => s.trim().toLowerCase();

/** The objects whose name contains the text: the exact name first, then names that start with it, then the rest (#211). */
export function matchObjects(objects: readonly ModelObject[], text: string): ModelObject[] {
  const q = norm(text);
  const rank = (o: ModelObject) => (norm(o.name) === q ? 0 : norm(o.name).startsWith(q) ? 1 : 2);
  return objects.filter((o) => norm(o.name).includes(q)).sort((a, b) => rank(a) - rank(b));
}

/** The keyboard path for drag-to-connect: type to find the parent, Enter picks it, Enter again (or the button) adds the link. */
export function AddRelationship({ doc, object, onAdd }: { doc: ModelDoc; object: ModelObject; onAdd(parent: string): void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<string>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const found = open ? matchObjects(doc.objects, text) : [];
  // A name typed in full counts as chosen, without picking it from the list.
  const parent = doc.objects.find((o) => o.id === picked) ?? doc.objects.find((o) => norm(o.name) === norm(text));
  const show = (at: number) => {
    setOpen(true);
    setActive(at);
  };
  const pick = (o: ModelObject) => {
    setText(o.name);
    setPicked(o.id);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show(0);
      else if (e.key === 'ArrowDown') setActive(active + 1 < found.length ? active + 1 : 0);
      else setActive(active > 0 ? active - 1 : found.length - 1);
    } else if (e.key === 'Enter' && found[active]) {
      e.preventDefault(); // picks only; the next Enter adds
      pick(found[active]);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation(); // closes the list only, not the properties panel
      setOpen(false);
    }
  };
  return (
    <form
      className="stc-inline-form stc-add-relationship"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parent) return;
        setText('');
        setPicked(undefined);
        setOpen(false);
        input.current?.focus(); // the button is about to be disabled
        onAdd(parent.id);
      }}
    >
      <label htmlFor={id}>{object.name} references</label>
      <input
        ref={input}
        id={id}
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={found[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        placeholder="choose the parent"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setPicked(undefined);
          show(e.target.value.trim() ? 0 : -1);
        }}
        onClick={() => !open && show(-1)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <button type="submit" disabled={!parent}>
        Add relationship
      </button>
      {/* preventDefault keeps the focus in the input, so a press on the list does not close it first. */}
      <ul id={`${id}-list`} role="listbox" aria-label="Objects" hidden={!found.length} onMouseDown={(e) => e.preventDefault()}>
        {found.map((o, i) => (
          <li key={o.id} id={`${id}-${i}`} role="option" aria-selected={i === active} ref={i === active ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined} onClick={() => pick(o)}>
            {o.name}
          </li>
        ))}
      </ul>
      {open && !found.length && (
        <p className="stc-muted" role="status">
          No object has that name.
        </p>
      )}
    </form>
  );
}
