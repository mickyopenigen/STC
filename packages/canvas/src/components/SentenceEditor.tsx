import type { ModelOpBatch, Relationship } from '@stc/schema';
import { countChoices, countFields, countOf, type Half, type SetCount } from '../view/sentence.js';

/** The relationship as a sentence whose two counts are pickers (#209); one choice is one updateRelationship. */
export function SentenceEditor({ rel, from, to, emit }: { rel: Relationship; from: string; to: string; emit(ops: ModelOpBatch): void }) {
  const picker = (half: Half, label: string) => (
    <select
      aria-label={label}
      value={countOf(rel, half)}
      onChange={(e) => emit([{ op: 'updateRelationship', id: rel.id, set: countFields(rel, half, e.target.value as SetCount) }])}
    >
      {countChoices(rel, half).map((c) => (
        <option key={c} value={c}>
          {c === 'many' || c === 'one' ? `${c} (minimum not set)` : c}
        </option>
      ))}
    </select>
  );
  return (
    <p className="stc-sentence">
      Each <strong>{from}</strong> has {picker('has', `How many ${to} each ${from} has`)} <strong>{to}</strong>; each <strong>{to}</strong> belongs to{' '}
      {picker('belongs', `How many ${from} each ${to} belongs to`)} <strong>{from}</strong>.
    </p>
  );
}
