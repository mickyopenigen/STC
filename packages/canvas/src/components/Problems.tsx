// Diagnostics on the canvas (#89): count badges for nodes and edges, and the collapsible Problems drawer.
import type { Diagnostic, Fix } from '@stc/core';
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

/** Errors and warnings for this model grouped by object (model-level ones last), each with its hint and quick fixes. */
export function ProblemsDrawer({ doc, diagnostics, open, onToggle, reveal, applyFix }: ProblemsDrawerProps) {
  if (!diagnostics.length) return null;
  // Keyed by element id (names can repeat); model-level diagnostics ('') go last.
  const groups = new Map<string, { target: ProblemTarget; d: Diagnostic }[]>();
  for (const d of diagnostics) {
    const target = problemTarget(doc, d);
    const key = target.element ?? '';
    groups.set(key, [...(groups.get(key) ?? []), { target, d }]);
  }
  const model = groups.get('');
  groups.delete('');
  if (model) groups.set('', model);
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  return (
    <details className="stc-problems" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>
        Problems <ProblemBadge counts={{ errors, warnings: diagnostics.filter((d) => d.severity === 'warning').length }} />
      </summary>
      {[...groups].map(([key, rows]) => (
        <section key={key} aria-label={rows[0]!.target.group}>
          <h3>{rows[0]!.target.group}</h3>
          <ul>
            {rows.map(({ target, d }, i) => (
              <li key={i}>
                <button type="button" className="stc-link" onClick={() => reveal(target)} title={where(doc, d.path)}>
                  {d.severity} <code>{d.code}</code>: {problemText(doc, d)}
                </button>
                {problemHint(doc, d) && <div className="stc-problem-hint">Fix: {problemHint(doc, d)}</div>}
                {d.fixes && (
                  <span className="stc-problem-fixes">
                    {d.fixes.map((f) => (
                      <button type="button" key={f.title} onClick={() => applyFix(f)}>
                        {fixTitle(doc, f)}
                      </button>
                    ))}
                  </span>
                )}{' '}
                <LearnMore topic={d.code} about={d.code} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}
