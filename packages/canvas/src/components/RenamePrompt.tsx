// Renaming something whose table or column has a name of its own, pinned or not: ask whether that name follows (#212, #270).
import { namePins, physicalName, previewRename, renameEffect, tableName, unpinOps, type PhysicalRename } from '@stc/core/query';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { isPlaceholder } from '../edit/ops.js';

export interface RenameOp {
  op: 'updateObject' | 'updateAttribute' | 'updateRelationship';
  id: string;
  set: { name: string };
}

export interface RenameQuestion {
  op: RenameOp;
  what: 'table' | 'column';
  /** The logical name now. */
  from: string;
  /** The physical name now, and the one generated from the new logical name. */
  physical: string;
  generated: string;
  pinned: boolean;
  /** The other tables and columns that are renamed as well unless the name is kept. */
  also: PhysicalRename[];
  /** The two answers, each one batch. */
  follow: ModelOp[];
  keep: ModelOp[];
}

/** The question a rename raises when it is the only op and its table or column would get, or has a pin against, another name. */
export function renameQuestion(doc: ModelDoc | null, ops: readonly ModelOp[]): RenameQuestion | undefined {
  const op = ops[0];
  if (!doc || ops.length !== 1 || (op?.op !== 'updateObject' && op?.op !== 'updateAttribute' && op?.op !== 'updateRelationship')) return undefined;
  const name = op.set?.name;
  const element = [...doc.objects, ...doc.objects.flatMap((o) => o.attributes), ...doc.relationships].find((e) => e.id === op.id);
  if (name === undefined || !element || name === element.name) return undefined;
  const base = { op: op as RenameOp, from: element.name };
  const { renames, keep } = renameEffect(doc, op);
  const pins = namePins(doc).filter((p) => p.element === op.id && p.kind !== 'foreignKey');
  const pin = pins[0];
  const generated = pin && (pin.kind === 'table' ? tableName : physicalName)(name, doc.settings.namingStandard);
  if (pin && generated !== undefined && pin.name !== generated) {
    const what = pin.kind === 'table' ? 'table' : 'column';
    const follow = [op, ...unpinOps(doc, pins)];
    const also = previewRename(doc, follow).filter((r, i) => i > 0 || r.kind !== what || r.to !== generated);
    return { ...base, what, physical: pin.name, generated, pinned: true, also, follow, keep: [op, ...keep] };
  }
  const [first, ...also] = renames;
  if (!first || isPlaceholder(element.name)) return undefined;
  return { ...base, what: first.kind, physical: first.from, generated: first.to, pinned: false, also, follow: [op], keep: [op, ...keep] };
}

export function RenamePrompt({ rename, onAnswer, onCancel }: { rename: RenameQuestion; onAnswer(follow: boolean): void; onCancel(): void }) {
  const { what, from, op, physical, generated, pinned, also } = rename;
  return (
    <div
      className="stc-inline-form stc-rename stc-rename-prompt"
      role="alertdialog"
      aria-labelledby="stc-rename-question"
      aria-describedby={also.length ? 'stc-rename-also stc-rename-risk' : 'stc-rename-risk'}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // cancels the rename only, not the properties panel
        onCancel();
      }}
    >
      <p id="stc-rename-question">
        Renaming {from} to {op.set.name}.{' '}
        {pinned ? (
          <>
            Its {what} name is pinned as <code>{physical}</code>. Rename the {what} to <code>{generated}</code> too?
          </>
        ) : (
          <>
            The {what} is renamed too: <code>{physical}</code> → <code>{generated}</code>.
          </>
        )}
      </p>
      {also.length > 0 && (
        <div id="stc-rename-also">
          Renamed with it:
          <ul>
            {also.map((r) => (
              <li key={r.id}>
                {r.kind} <code>{r.from}</code> → <code>{r.to}</code>
                {r.kind === 'column' && <> in {r.table}</>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p id="stc-rename-risk" className="stc-muted">
        {what === 'table'
          ? 'If the table is already deployed, a create script makes a new, empty table; only an alter script renames it and keeps the data. '
          : 'If the table is already deployed, only an alter script renames the column in it. '}
        Queries that use the old name stop working.
      </p>
      <button type="button" onClick={() => onAnswer(true)}>
        Rename the {what} too
      </button>
      {/* The answer that changes nothing deployed has the focus, so a stray Enter is harmless. */}
      <button type="button" autoFocus onClick={() => onAnswer(false)}>
        Keep the name {physical}
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
