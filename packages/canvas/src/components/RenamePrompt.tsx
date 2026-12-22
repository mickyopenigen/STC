// Renaming an object or attribute whose table or column name is pinned: ask whether that name follows (#212).
import { namePins, physicalName, tableName, unpinOps } from '@stc/core/query';
import type { ModelDoc, ModelOp } from '@stc/schema';

export interface RenameOp {
  op: 'updateObject' | 'updateAttribute';
  id: string;
  set: { name: string };
}

export interface PinnedRename {
  op: RenameOp;
  what: 'table' | 'column';
  /** The logical name now. */
  from: string;
  /** The pinned physical name, and the one generated from the new logical name. */
  pinned: string;
  generated: string;
  /** Ops that remove the pin, for the same batch as the rename. */
  unpin: ModelOp[];
}

/** The rename in a batch when it is the only op and leaves a pinned physical name behind; undefined when there is nothing to ask. */
export function pinnedRename(doc: ModelDoc | null, ops: readonly ModelOp[]): PinnedRename | undefined {
  const op = ops[0];
  if (!doc || ops.length !== 1 || (op?.op !== 'updateObject' && op?.op !== 'updateAttribute')) return undefined;
  const name = op.set?.name;
  if (name === undefined) return undefined;
  const what = op.op === 'updateObject' ? 'table' : 'column';
  const element = (what === 'table' ? doc.objects : doc.objects.flatMap((o) => o.attributes)).find((e) => e.id === op.id);
  const pins = namePins(doc).filter((p) => p.element === op.id);
  const generated = (what === 'table' ? tableName : physicalName)(name, doc.settings.namingStandard);
  if (!element || !pins[0] || pins[0].name === generated) return undefined;
  return { op: op as RenameOp, what, from: element.name, pinned: pins[0].name, generated, unpin: unpinOps(doc, pins) };
}

export function RenamePrompt({ rename, onAnswer, onCancel }: { rename: PinnedRename; onAnswer(follow: boolean): void; onCancel(): void }) {
  const { what, from, op, pinned, generated } = rename;
  return (
    <div
      className="stc-inline-form stc-rename stc-rename-prompt"
      role="alertdialog"
      aria-labelledby="stc-rename-question"
      aria-describedby="stc-rename-risk"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // cancels the rename only, not the properties panel
        onCancel();
      }}
    >
      <p id="stc-rename-question">
        Renaming {from} to {op.set.name}. Its {what} name is pinned as <code>{pinned}</code>. Rename the {what} to <code>{generated}</code> too?
      </p>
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
        Keep {pinned}
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
