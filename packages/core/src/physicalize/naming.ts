import type { NamingStandard } from '@stc/schema';
import { slugify } from '../ids/slug.js';

const CASE: Readonly<Record<NonNullable<NamingStandard['case']>, RegExp>> = {
  snake: /^[a-z0-9]+(_[a-z0-9]+)*$/,
  upper_snake: /^[A-Z0-9]+(_[A-Z0-9]+)*$/,
  camel: /^[a-z0-9][a-zA-Z0-9]*$/,
  pascal: /^[A-Z0-9][a-zA-Z0-9]*$/,
};

/** Logical name -> physical name: slug words, abbreviations (whole words, author order), then case (D48). */
export function physicalName(logical: string, ns: NamingStandard = {}): string {
  let slug = slugify(logical);
  for (const a of ns.abbreviations ?? []) {
    slug = slug.replace(new RegExp(`(^|_)${slugify(a.word)}(?=_|$)`, 'g'), `$1${slugify(a.abbreviation)}`);
  }
  const words = slug.split('_');
  const cap = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1);
  switch (ns.case ?? 'snake') {
    case 'snake':
      return slug;
    case 'upper_snake':
      return slug.toUpperCase();
    case 'camel':
      return words.map((w, i) => (i === 0 ? w : cap(w))).join('');
    case 'pascal':
      return words.map(cap).join('');
  }
}

export function tableName(logical: string, ns: NamingStandard = {}): string {
  return `${ns.tablePrefix ?? ''}${physicalName(logical, ns)}${ns.tableSuffix ?? ''}`;
}

/**
 * Why `name` breaks the standard, or undefined. Length and reserved words are errors; a case mismatch is only a style
 * warning, since generated names always match the case and only pins or configured names (prefix, audit, scd2) can miss it.
 */
export function namingProblem(name: string, ns: NamingStandard = {}): { code: 'NAMING_VIOLATION' | 'NAMING_STYLE'; problem: string } | undefined {
  const c = ns.case ?? 'snake';
  if (ns.maxLength !== undefined && name.length > ns.maxLength) return { code: 'NAMING_VIOLATION', problem: `"${name}" is longer than ${ns.maxLength} characters` };
  if ((ns.reservedWords ?? []).some((w) => w.toLowerCase() === name.toLowerCase())) return { code: 'NAMING_VIOLATION', problem: `"${name}" is a reserved word` };
  if (!CASE[c].test(name)) return { code: 'NAMING_STYLE', problem: `"${name}" is not ${c} case` };
  return undefined;
}
