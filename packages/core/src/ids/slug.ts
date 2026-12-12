// Locale-independent: NFKD + mark stripping + a small ASCII fold table; no Intl, no toLocale*.
const FOLD: Readonly<Record<string, string>> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', þ: 'th', ı: 'i' };

/** 'Customer Address' -> 'customer_address'. Never empty (falls back to 'unnamed'). */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[ßæœøđðłþı]/g, (c) => FOLD[c] ?? '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'unnamed';
}

/** `<prefix>_<slug>`, with `_2`, `_3`… appended on collision. IDs are immutable once assigned. */
export function uniqueId<P extends string>(prefix: P, name: string, taken: { has(id: string): boolean }): `${P}_${string}` {
  const base = `${prefix}_${slugify(name)}` as const;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}
