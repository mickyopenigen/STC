// A relationship said in one plain sentence (#209), both ways: cardinality and optionality to words, and a
// chosen word back to the fields it changes. Shared by the relationship editor and the edge tooltips.
import type { Relationship } from '@stc/schema';

const MANY = ['zero or more', 'one or more'] as const;
const ONE = ['at most one', 'exactly one'] as const;
export type SetCount = (typeof MANY)[number] | (typeof ONE)[number];
/** How many of the other object; `many` and `one` leave open whether there can be none (optionality unset, D58). */
export type Count = SetCount | 'many' | 'one';
/** `has`: how many `to` each `from` has. `belongs`: how many `from` each `to` belongs to. */
export type Half = 'has' | 'belongs';
type Fields = Pick<Relationship, 'cardinality' | 'fromOptional' | 'toOptional'>;

export function countOf(r: Fields, half: Half): Count {
  const many = half === 'has' ? r.cardinality !== '1:1' : r.cardinality === 'M:N';
  const optional = half === 'has' ? r.fromOptional : r.toOptional;
  if (optional === undefined) return many ? 'many' : 'one';
  return (many ? MANY : ONE)[optional ? 0 : 1];
}

/** "Each Account has zero or more Loan; each Loan belongs to exactly one Account." */
export const relationshipSentence = (r: Fields, from: string, to: string): string =>
  `Each ${from} has ${countOf(r, 'has')} ${to}; each ${to} belongs to ${countOf(r, 'belongs')} ${from}.`;

/**
 * What one half can change to while the other stays as it is. "Has one, belongs to many" is no cardinality (it is
 * 1:N the other way round), so it is never offered. An unset count is listed only while it is the value.
 */
export function countChoices(r: Fields, half: Half): Count[] {
  const now = countOf(r, half);
  const many = half === 'has' || r.cardinality !== '1:1';
  const one = half === 'belongs' || r.cardinality !== 'M:N';
  return [...(now === 'many' || now === 'one' ? [now] : []), ...(many ? MANY : []), ...(one ? ONE : [])];
}

/** The fields that choosing `count` for one half changes; the other half's optionality is never written. */
export function countFields(r: Fields, half: Half, count: SetCount): Partial<Fields> {
  const many = count === 'zero or more' || count === 'one or more';
  const optional = count === 'zero or more' || count === 'at most one';
  const [hasMany, belongsMany] = half === 'has' ? [many, r.cardinality === 'M:N'] : [r.cardinality !== '1:1', many];
  const cardinality = belongsMany ? 'M:N' : hasMany ? '1:N' : '1:1';
  const key = half === 'has' ? 'fromOptional' : 'toOptional';
  return { ...(cardinality !== r.cardinality ? { cardinality } : {}), ...(optional !== r[key] ? { [key]: optional } : {}) };
}
