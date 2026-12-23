// A new relationship that links an object to itself, or two objects that already have one: ask before adding it (#211).
import { useEffect, useState } from 'react';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { objectName } from '../view/keys.js';

export interface LinkQuestion {
  question: string;
  hint: string;
  yes: string;
}

/** What to ask about a batch that adds a relationship; undefined when there is nothing to ask. */
export function linkQuestion(doc: ModelDoc | null, ops: readonly ModelOp[]): LinkQuestion | undefined {
  const add = ops.find((o) => o.op === 'addRelationship');
  if (!doc || !add) return undefined;
  const [from, to] = [objectName(doc, add.from), objectName(doc, add.to)];
  const self = add.from === add.to;
  const same = doc.relationships.filter((r) => (r.from === add.from && r.to === add.to) || (r.from === add.to && r.to === add.from)).map((r) => `“${r.name}”`);
  if (same.length)
    return {
      question: `${self ? `${from} is already linked to itself` : `${to} and ${from} are already linked`} by ${same.join(' and ')}. Add another relationship?`,
      hint: 'Two make sense when they mean different things, such as a home address and a work address. Name each one for what it means: foreign key columns that would clash are named after their relationship.',
      yes: 'Add another relationship',
    };
  if (!self) return undefined;
  return {
    question: `Link ${from} to itself?`,
    hint: `This is for when one ${from} refers to another, as an employee does to their manager. Afterwards, rename the relationship to what it means, such as “managed by”: its foreign key column is named after it.`,
    yes: `Link ${from} to itself`,
  };
}

export function LinkPrompt({ ask, onYes, onCancel }: { ask: LinkQuestion; onYes(): void; onCancel(): void }) {
  // Read while rendering, before the autofocus below: the answer gives the focus back.
  const [before] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    },
    [before],
  );
  return (
    <div
      className="stc-inline-form stc-rename stc-rename-prompt"
      role="alertdialog"
      aria-labelledby="stc-link-question"
      aria-describedby="stc-link-hint"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // cancels the link only, not the properties panel
        onCancel();
      }}
    >
      <p id="stc-link-question">{ask.question}</p>
      <p id="stc-link-hint" className="stc-muted">
        {ask.hint}
      </p>
      <button type="button" onClick={onYes}>
        {ask.yes}
      </button>
      {/* The answer that changes nothing has the focus, so a stray Enter is harmless. */}
      <button type="button" autoFocus onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
