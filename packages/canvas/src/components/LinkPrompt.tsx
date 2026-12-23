// A new relationship that links an object to itself, or two objects that already have one: ask before adding it (#211).
import { useEffect, useState } from 'react';
import { physicalName } from '@stc/core/query';
import type { ModelDoc, ModelOp } from '@stc/schema';
import { objectName } from '../view/keys.js';

export interface LinkQuestion {
  question: string;
  hint: string;
  yes: string;
  /** For a link from an object to itself, whose column is named after it (#285): asks for a name. Returns what is wrong with one. */
  checkName?(name: string): string | undefined;
}

/** What to ask about a batch that adds a relationship; undefined when there is nothing to ask. */
export function linkQuestion(doc: ModelDoc | null, ops: readonly ModelOp[]): LinkQuestion | undefined {
  const add = ops.find((o) => o.op === 'addRelationship');
  if (!doc || !add) return undefined;
  const [from, to] = [objectName(doc, add.from), objectName(doc, add.to)];
  const self = add.from === add.to;
  const same = doc.relationships.filter((r) => (r.from === add.from && r.to === add.to) || (r.from === add.to && r.to === add.from)).map((r) => `“${r.name}”`);
  // Drawn from an attribute row, that attribute is the column and keeps its name.
  const named = `${ops.length > 1 ? '' : 'The foreign key column is named after what you enter. '}Left empty, the relationship is called “${add.name}”.`;
  const checkName = (name: string): string | undefined => {
    if (!/[\p{L}\p{N}]/u.test(name)) return 'Use at least one letter or digit.';
    const ns = doc.settings.namingStandard;
    const taken = doc.relationships.find((r) => (r.from === add.from || r.to === add.from) && physicalName(r.name, ns) === physicalName(name, ns));
    return taken && `This is too close to “${taken.name}”, which ${from} already has. Enter another name.`;
  };
  if (self && same.length)
    return {
      question: `${from} is already linked to itself by ${same.join(' and ')}. Add another relationship?`,
      hint: `Two make sense when they mean different things. ${named}`,
      yes: 'Add another relationship',
      checkName,
    };
  if (same.length)
    return {
      question: `${to} and ${from} are already linked by ${same.join(' and ')}. Add another relationship?`,
      hint: 'Two make sense when they mean different things, such as a home address and a work address. Name each one for what it means: foreign key columns that would clash are named after their relationship.',
      yes: 'Add another relationship',
    };
  if (!self) return undefined;
  return {
    question: `Link ${from} to itself?`,
    hint: `This is for when one ${from} refers to another, as an employee does to their manager. ${named}`,
    yes: `Link ${from} to itself`,
    checkName,
  };
}

export function LinkPrompt({ ask, onYes, onCancel }: { ask: LinkQuestion; onYes(name?: string): void; onCancel(): void }) {
  const [problem, setProblem] = useState<string>();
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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
          const wrong = name ? ask.checkName?.(name) : undefined;
          setProblem(wrong);
          if (!wrong) onYes(name || undefined);
        }}
      >
        {ask.checkName && (
          <label key={ask.question}>
            What does the link mean?{' '}
            <input
              name="name"
              placeholder="for example: refinances"
              autoComplete="off"
              autoFocus
              aria-invalid={!!problem}
              aria-describedby={problem ? 'stc-link-problem' : undefined}
              onChange={() => setProblem(undefined)}
              // A stray Enter is harmless: without a name, only the button adds the link.
              onKeyDown={(e) => e.key === 'Enter' && !e.currentTarget.value.trim() && e.preventDefault()}
            />
          </label>
        )}
        <button type="submit">{ask.yes}</button>
        {/* Without a name to ask for, the answer that changes nothing has the focus, for the same reason. */}
        <button type="button" autoFocus={!ask.checkName} onClick={onCancel}>
          Cancel
        </button>
      </form>
      {problem && (
        <p id="stc-link-problem" className="stc-field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
