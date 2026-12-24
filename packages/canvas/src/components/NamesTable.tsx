// Every name in the model in one table (#311): the old name on the left, the new one typed on the right.
import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { NameRow } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import type { RenamedMessage } from '../protocol.js';

interface Line {
  id: string;
  name: string;
  kind: 'object' | 'attribute' | 'relationship';
  /** Shown after the old name. */
  note: string;
  /** What the field is called for screen readers. */
  label: string;
  /** Declared as a foreign key: it follows the key it points to unless it has a row of its own. */
  isForeignKey?: boolean;
}

function linesOf(doc: ModelDoc): Line[] {
  const objects = new Map(doc.objects.map((o) => [o.id, o.name]));
  return [
    ...doc.objects.flatMap((o): Line[] => [
      { id: o.id, name: o.name, kind: 'object', note: 'object', label: `object ${o.name}` },
      ...o.attributes.map((a): Line => ({ id: a.id, name: a.name, kind: 'attribute', note: '', label: `${a.name} in ${o.name}`, isForeignKey: !!a.fkOf })),
    ]),
    ...doc.relationships.map((r): Line => {
      const ends = `${objects.get(r.from) ?? r.from} to ${objects.get(r.to) ?? r.to}`;
      return { id: r.id, name: r.name, kind: 'relationship', note: `relationship, ${ends}`, label: `relationship ${r.name}, ${ends}` };
    }),
  ];
}

type RowProps = Line & { error: string | undefined; drafts: Map<string, string> };

// shortcut: every row is in the page, so Tab reaches all of them; virtualize if models outgrow 10,000 names.
const Row = memo(function Row({ id, name, kind, note, label, error, drafts }: RowProps) {
  return (
    <tr className={`stc-names-${kind}`}>
      <th scope="row">
        {name} {note && <span className="stc-muted">{note}</span>}
      </th>
      <td>
        <input
          aria-label={`New name for ${label}`}
          aria-invalid={!!error}
          aria-describedby={error ? `stc-names-error-${id}` : undefined}
          defaultValue={drafts.get(id)}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => void drafts.set(id, e.target.value)}
        />
        {error && (
          <div id={`stc-names-error-${id}`} className="stc-field-error">
            {error}
          </div>
        )}
      </td>
    </tr>
  );
});

export interface NamesTableProps {
  doc: ModelDoc;
  /** Typed names by element id. The caller keeps them, so closing the table loses nothing; cleared once applied. */
  drafts: Map<string, string>;
  /** The host's last answer to `onRename`. */
  answer: RenamedMessage | null;
  /** Sends every typed name as one batch. */
  onRename(rows: NameRow[]): void;
  /** `renamed` is how many names were changed; undefined when the user only closes the table. */
  onClose(renamed?: number): void;
}

export function NamesTable({ doc, drafts, answer, onRename, onClose }: NamesTableProps) {
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** The rows waiting for an answer, and how many of them change a name. */
  const sent = useRef<{ rows: NameRow[]; count: number }>(undefined);
  const [errors, setErrors] = useState<{ byId: ReadonlyMap<string, string>; general: string[] }>({ byId: new Map(), general: [] });
  const lines = linesOf(doc);

  useEffect(() => form.current!.querySelector('input')?.focus(), []);
  useEffect(() => {
    const was = sent.current;
    if (!was || !answer) return;
    sent.current = undefined;
    if (!answer.errors.length) {
      drafts.clear();
      onClose(was.count);
      return;
    }
    const byId = new Map<string, string>();
    const general: string[] = [];
    for (const { line, message } of answer.errors) {
      const id = line === undefined ? undefined : was.rows[line - 1]?.old;
      if (id === undefined) general.push(message);
      else byId.set(id, byId.has(id) ? `${byId.get(id)} ${message}` : message);
    }
    setErrors({ byId, general });
  }, [answer]);
  useEffect(() => form.current!.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [errors]);

  const submit = () => {
    if (sent.current) return;
    const typed = lines.map((l) => ({ ...l, to: drafts.get(l.id)?.trim() ?? '' })).filter((l) => l.to);
    const count = typed.filter((l) => l.to !== l.name).length;
    if (!count) return setErrors({ byId: new Map(), general: ['Type a new name on at least one line first.'] });
    const rows = typed.filter((l) => l.to !== l.name || l.isForeignKey).map((l, i) => ({ line: i + 1, old: l.id, name: l.to }));
    sent.current = { rows, count };
    onRename(rows);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      return onClose();
    }
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) return submit();
    const inputs = [...form.current!.querySelectorAll('input')];
    (inputs[inputs.indexOf(e.target) + 1] ?? button.current)?.focus();
  };

  return (
    <form
      ref={form}
      className="stc-names"
      aria-labelledby="stc-names-title"
      onKeyDown={onKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="stc-names-bar">
        <h2 id="stc-names-title">Names</h2>
        <p className="stc-muted">
          Type the new name next to the old one. A line you leave empty keeps its name. Enter goes to the next line, Ctrl+Enter renames everything, and Escape closes the table and keeps what you typed.
        </p>
        <p className="stc-muted">Tables, columns and foreign keys get the new names too. Where they are already deployed, an alter script renames them.</p>
        <button ref={button} type="submit" aria-keyshortcuts="Control+Enter">
          Rename all
        </button>{' '}
        <button type="button" onClick={() => onClose()}>
          Close
        </button>
        <div role="alert" className="stc-field-error">
          {errors.byId.size > 0 && `Nothing was renamed. ${errors.byId.size === 1 ? 'One line has' : `${errors.byId.size} lines have`} a problem.`}
          {errors.general.map((m) => (
            <div key={m}>{m}</div>
          ))}
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Old name</th>
            <th scope="col">New name</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <Row key={l.id} {...l} error={errors.byId.get(l.id)} drafts={drafts} />
          ))}
        </tbody>
      </table>
    </form>
  );
}
