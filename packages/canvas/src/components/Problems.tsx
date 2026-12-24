// Diagnostics on the canvas (#89): count badges for nodes and edges, and the collapsible Problems drawer.
import { useId, useMemo, useState } from 'react';
import type { Diagnostic, Fix } from '@stc/core';
import { problemsOf, type Problem } from '@stc/core/query';
import type { ModelDoc } from '@stc/schema';
import { LearnMore } from './LearnMore.js';
import { fixTitle, problemHint, problemTarget, problemText, where, type ProblemCounts, type ProblemTarget } from '../view/problems.js';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Error and warning counts; renders nothing when both are zero. */
export function ProblemBadge({ counts }: { counts: ProblemCounts | undefined }) {
  if (!counts) return null;
  return (
    <>
      {counts.errors > 0 && (
        <span className="stc-problem-badge stc-problem-error" role="img" aria-label={plural(counts.errors, 'error')} title={plural(counts.errors, 'error')}>
          {counts.errors}
        </span>
      )}
      {counts.warnings > 0 && (
        <span className="stc-problem-badge stc-problem-warning" role="img" aria-label={plural(counts.warnings, 'warning')} title={plural(counts.warnings, 'warning')}>
          {counts.warnings}
        </span>
      )}
    </>
  );
}

export interface ProblemsDrawerProps {
  doc: ModelDoc;
  diagnostics: readonly Diagnostic[];
  open: boolean;
  onToggle(open: boolean): void;
  /** Selects, focuses and opens the element a diagnostic points at. */
  reveal(target: ProblemTarget): void;
  /** Posts a fix as one op batch. */
  applyFix(fix: Fix): void;
}

/** Picking the key when it is not clear which attribute it is: a list and a button, so moving through the list changes nothing. */
function KeyChoice({ object, choices, applyFix }: { object: string; choices: readonly Fix[]; applyFix(fix: Fix): void }) {
  const id = useId();
  const [at, setAt] = useState('');
  const fix = choices[Number(at)];
  return (
    <span className="stc-problem-key">
      <label htmlFor={id}>Key of {object}</label>
      <select id={id} value={at} onChange={(e) => setAt(e.target.value)}>
        <option value="">(choose an attribute)</option>
        {choices.map((f, i) => (
          <option key={i} value={i}>
            {f.title}
          </option>
        ))}
      </select>
      <button type="button" disabled={at === '' || !fix} onClick={() => applyFix(fix!)}>
        Make it the key
      </button>
    </span>
  );
}

/** What goes away with a cause: "3 errors and 1 warning caused by this". */
function followOnText(rows: readonly Diagnostic[]): string {
  const count = (severity: string, word: string) => {
    const n = rows.filter((d) => d.severity === severity).length;
    return n ? [plural(n, word)] : [];
  };
  return `${[...count('error', 'error'), ...count('warning', 'warning'), ...count('info', 'note')].join(' and ')} caused by this`;
}

/** Errors and warnings for this model grouped by object (model-level ones last), each with its hint and quick fixes. What follows from another problem is folded under it (#313). */
export function ProblemsDrawer({ doc, diagnostics, open, onToggle, reveal, applyFix }: ProblemsDrawerProps) {
  const problems = useMemo(() => problemsOf(doc, diagnostics), [doc, diagnostics]);
  if (!problems.length) return null;
  // Keyed by element id (names can repeat); model-level diagnostics ('') go last.
  const groups = new Map<string, { target: ProblemTarget; p: Problem }[]>();
  for (const p of problems) {
    const target = problemTarget(doc, p.cause);
    const key = target.element ?? '';
    groups.set(key, [...(groups.get(key) ?? []), { target, p }]);
  }
  const model = groups.get('');
  groups.delete('');
  if (model) groups.set('', model);
  const count = (severity: Diagnostic['severity']) => problems.filter((p) => p.cause.severity === severity).length;
  const line = (d: Diagnostic, target: ProblemTarget) => (
    <button type="button" className="stc-link" onClick={() => reveal(target)} title={where(doc, d.path)}>
      {d.severity} <code>{d.code}</code>: {problemText(doc, d)}
    </button>
  );
  return (
    <details className="stc-problems" open={open} onToggle={(e) => e.target === e.currentTarget && onToggle(e.currentTarget.open)}>
      <summary>
        Problems <ProblemBadge counts={{ errors: count('error'), warnings: count('warning') }} />
      </summary>
      {[...groups].map(([key, rows]) => (
        <section key={key} aria-label={rows[0]!.target.group}>
          <h3>{rows[0]!.target.group}</h3>
          <ul>
            {rows.map(({ target, p: { cause: d, followOns, fixes, keyChoices } }, i) => (
              <li key={i}>
                {line(d, target)}
                {problemHint(doc, d) && <div className="stc-problem-hint">Fix: {problemHint(doc, d)}</div>}
                {fixes.length > 0 && (
                  <span className="stc-problem-fixes">
                    {fixes.map((f) => (
                      <button type="button" key={f.title} onClick={() => applyFix(f)}>
                        {fixTitle(doc, f)}
                      </button>
                    ))}
                  </span>
                )}
                {keyChoices && <KeyChoice object={target.group} choices={keyChoices} applyFix={applyFix} />}{' '}
                <LearnMore topic={d.code} about={d.code} />
                {followOns.length > 0 && (
                  <details className="stc-problem-follow-ons">
                    <summary>{followOnText(followOns)}</summary>
                    <ul>
                      {followOns.map((f, j) => (
                        <li key={j}>{line(f, problemTarget(doc, f))}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}
