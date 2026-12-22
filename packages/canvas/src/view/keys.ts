// One plain-words story for foreign keys (#145), shared by the relationship Keys section, logical edge tooltips
// and physical column tags. Reads only: the mapping itself comes from core (fkMappings) or the stored physical layer.
import type { FkEnd, FkMapping, FkPair } from '@stc/core/query';
import type { ModelDoc, Relationship } from '@stc/schema';

export const NOT_REFERENCED = 'Not referenced by any table yet';

/** `loan.account_number → account.account_number` */
export const pairText = (table: string, column: string, refTable: string, refColumn: string): string => `${table}.${column} → ${refTable}.${refColumn}`;

export const objectName = (doc: ModelDoc, id: string): string => doc.objects.find((o) => o.id === id)?.name ?? id;

/** `loan.account_number → account.account_number (Account's business key)`, plus a pinned or declared name. */
export function pairLine(doc: ModelDoc, m: FkMapping, e: FkEnd, p: FkPair): string {
  const key = `${objectName(doc, e.object)}'s ${p.key.kind === 'businessKey' ? 'business key' : 'surrogate key'}`;
  const attr = p.name.kind === 'fkOf' ? p.name.attr : undefined;
  const named = attr ? `; column is attribute ${doc.objects.flatMap((o) => o.attributes).find((a) => a.id === attr)?.name ?? attr}` : p.name.kind === 'pinned' ? '; name pinned' : '';
  return `${pairText(m.table, p.column, e.table, p.references.column)} (${key}${named})`;
}

/** Which object holds the FK, in plain words. */
export function holderText(doc: ModelDoc, r: Relationship, m: FkMapping | undefined): string {
  if (!m) return `No foreign key yet: ${objectName(doc, r.from)} needs a primary key (Key: Primary on an attribute) or a surrogate key, and both objects need the logical layer.`;
  if (m.bridge) return `Neither object holds a foreign key: table ${m.table} links them, with a foreign key to each.`;
  return `${objectName(doc, r.to)} holds the foreign key.`;
}

/** Logical edge tooltip: "Loan holds the foreign key: Loan → Account via account_number". */
export function edgeTitle(doc: ModelDoc, r: Relationship, m: FkMapping | undefined): string {
  if (!m || m.bridge) return holderText(doc, r, m);
  const via = m.ends.flatMap((e) => e.pairs.map((p) => p.column)).join(', ');
  return `${objectName(doc, r.to)} holds the foreign key: ${objectName(doc, r.to)} → ${objectName(doc, r.from)} via ${via}`;
}

/** PK column tooltip: what the key is, then what references it. */
export const pkText = (kind: string, referencedBy: readonly string[]): string =>
  `${kind}. ${referencedBy.length ? `Referenced by: ${referencedBy.join(', ')}` : NOT_REFERENCED}`;
