// Many renames as one batch, from a two-column table of old and new names (D82, `stc rename --map`).
import { validateModelOps, type ModelDoc, type ModelOp } from '@stc/schema';
import { applyOps, schemaDiagnostics } from '../doc/engine.js';
import type { OpContext } from '../doc/kind.js';
import { modelKind } from '../model/kind.js';
import { physicalize } from '../physicalize/engine.js';
import { namePins, unpinOps, type NamePin } from '../physicalize/pins.js';
import { fromPointer, type Diagnostic } from '../validate/codes.js';
import { findTargets, renameOps, type EditTarget } from './edit.js';
import { splitTable } from './unpin.js';

/** One row: an element's name now, and its new name. `line` is where it is in the file, from 1. */
export interface NameRow {
  line: number;
  old: string;
  name: string;
}
export interface RowError {
  line: number;
  message: string;
}

/** The cells of one line; a cell in double quotes may hold the separator, and "" is a quote. Undefined when quotes do not pair up. */
function cells(line: string, sep: string): string[] | undefined {
  const out: string[] = [];
  for (let at = 0; ; at++) {
    const rest = line.slice(at);
    const quoted = /^ *"((?:[^"]|"")*)" */.exec(rest);
    const plain = rest.split(sep, 1)[0]!;
    if (!quoted && plain.trimStart().startsWith('"')) return undefined;
    out.push((quoted ? quoted[1]!.replace(/""/g, '"') : plain).trim());
    at += (quoted ? quoted[0] : plain).length;
    if (at >= line.length) return out;
    if (line[at] !== sep) return undefined;
  }
}

/**
 * Reads a mapping file: `old name,new name` per line, as a spreadsheet saves it (commas, semicolons or tabs, quoted
 * cells). Empty lines, lines that start with # and a first line `old,new` are skipped.
 */
export function parseNameMap(text: string): { rows: NameRow[]; errors: RowError[] } {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .map((t, i) => ({ t, line: i + 1 }))
    .filter(({ t }) => /[^\s,;]/.test(t) && !t.trimStart().startsWith('#'));
  const rows: NameRow[] = [];
  const errors: RowError[] = [];
  const first = (lines[0]?.t ?? '').replace(/"[^"]*"/g, '');
  const sep = ['\t', ',', ';'].find((s) => first.includes(s)) ?? ',';
  lines.forEach(({ t, line }, i) => {
    const row = cells(t, sep);
    if (!row) return void errors.push({ line, message: 'a double quote is not closed or not doubled. Put the whole name in quotes, and write a quote inside it twice.' });
    while (row.length > 2 && !row.at(-1)) row.pop(); // empty spreadsheet columns
    const [old = '', name = ''] = row;
    if (i === 0 && old.toLowerCase() === 'old' && name.toLowerCase() === 'new') return;
    if (row.length > 2) errors.push({ line, message: `there are ${row.length} values, but a line has two: the old name and the new name. Put a name that contains the separator in double quotes.` });
    else if (!old) errors.push({ line, message: `the old name is missing before ${name}.` });
    else if (!name) errors.push({ line, message: `${old} has no new name. Add one, or remove the line.` });
    else rows.push({ line, old, name });
  });
  if (!rows.length && !errors.length) errors.push({ line: 1, message: 'there are no names in the file. Write one "old name,new name" per line.' });
  return { rows, errors };
}

/** `ref` as a name in the model, else as a name in the database: `table` or `table.column`, in any case. */
function resolveRef(doc: ModelDoc, ref: string): EditTarget[] {
  const found = findTargets(doc, ref);
  if (found.length) return found;
  const same = (name: string): boolean => name.toLowerCase() === ref.toLowerCase();
  const ids = doc.physical.flatMap((t) =>
    same(t.name) ? t.realizes.slice(0, 1) : t.columns.flatMap((c) => (c.realizes !== undefined && same(`${t.name}.${c.name}`) ? [c.realizes] : [])),
  );
  return [...new Set(ids)].flatMap((id) => findTargets(doc, id));
}

/** Why `ref` is not found: a generated foreign key column has no element of its own. */
function notFound(doc: ModelDoc, ref: string): string {
  for (const t of doc.physical) {
    const prefixes = [t.name, ...doc.objects.filter((o) => t.realizes.includes(o.id)).map((o) => o.name)];
    const c = t.columns.find((x) => prefixes.some((p) => `${p}.${x.name}`.toLowerCase() === ref.toLowerCase()));
    const f = c && t.foreignKeys?.find((x) => x.columns.includes(c.id));
    if (!f) continue;
    const to = doc.physical.find((x) => x.id === f.references.table);
    const key = to?.columns.find((x) => x.id === f.references.columns[f.columns.indexOf(c.id)]);
    return `${ref} is a foreign key column. It is generated${to && key ? ` from ${to.name}.${key.name}` : ''} and gets its name there, so remove this line.`;
  }
  return `the model has no ${ref}. Use the name of an object, relationship or code list, or Object.Attribute; stc show lists them.`;
}

export interface RenamedElement {
  target: EditTarget;
  name: string;
  line: number;
  /** A foreign key attribute that no row names, renamed with the key it points to. */
  follows: boolean;
}
export type RenameManyResult =
  | {
      ok: true;
      ops: ModelOp[];
      names: RenamedElement[];
      /** Table and column names of the renamed elements that stay, because they are pinned. */
      pinned: NamePin[];
      /** The rows behind an error that applying `ops` gives, such as two that lead to one column name. */
      linesOf(d: Diagnostic): number[];
    }
  | { ok: false; errors: RowError[] };

/**
 * One batch that renames every row's element. Each `old` is a name before the batch, so the order of the rows does
 * not matter and names can be swapped. A foreign key attribute with the same name as the key it points to follows it,
 * unless a row names it. With `physical`, the pinned names of all these go, and those of foreign key columns that
 * point to a renamed key. Every bad row is reported, and then nothing is renamed.
 */
export function renameMany(doc: ModelDoc, rows: readonly NameRow[], physical: boolean, ctx: OpContext = {}): RenameManyResult {
  const names = new Map<string, RenamedElement>();
  const errors: RowError[] = [];
  for (const { line, old, name } of rows) {
    const found = resolveRef(doc, old);
    const target = found[0];
    if (!target) errors.push({ line, message: notFound(doc, old) });
    else if (found.length > 1) {
      const labels = found.map((t) => t.label);
      const use = new Set(labels).size === labels.length && !labels.includes(old) ? labels : found.map((t) => `${t.id} (${t.kind} ${t.label})`);
      errors.push({ line, message: `${old} is the name of ${found.length} things. Use one of: ${use.join(', ')}.` });
    } else if (names.has(target.id)) errors.push({ line, message: `${target.label} already gets a new name on line ${names.get(target.id)!.line}.` });
    else names.set(target.id, { target, name, line, follows: false });
  }
  const rowsById = [...names.values()];
  const attributes = new Map(doc.objects.flatMap((o) => o.attributes.map((a) => [a.id, a] as const)));
  /** The key attribute an FK column points to; `attr` may be left out for a key of one attribute. */
  const keyOf = (relationship: string, end: 'from' | 'to', attr: string | undefined): string | undefined => {
    if (attr !== undefined) return attr;
    const parent = doc.relationships.find((r) => r.id === relationship)?.[end];
    const keys = doc.objects.find((o) => o.id === parent)?.attributes.filter((a) => a.keyRole === 'primary');
    return keys?.length === 1 ? keys[0]!.id : undefined;
  };
  // A foreign key may point to a key that is itself one, so repeat until none is added.
  for (let before = -1; before < names.size; ) {
    before = names.size;
    for (const a of attributes.values()) {
      const key = a.fkOf && !names.has(a.id) ? keyOf(a.fkOf.relationship, 'from', a.fkOf.attr) : undefined;
      const hit = key === undefined ? undefined : names.get(key);
      if (hit && attributes.get(key!)?.name === a.name) names.set(a.id, { target: findTargets(doc, a.id)[0]!, name: hit.name, line: hit.line, follows: true });
    }
  }
  const all = [...names.values()];
  const each = all.map((n) => renameOps(doc, n.target, n.name, false));
  const renames = each.flatMap((e) => e.ops);
  for (const d of schemaDiagnostics(validateModelOps, renames)) {
    const n = all[Number(fromPointer(d.path)[0])];
    if (n) errors.push({ line: n.line, message: `${n.name}: ${d.message}` });
  }
  if (errors.length) return { ok: false, errors: errors.sort((a, b) => a.line - b.line) };

  const pins = namePins(doc);
  const gone = pins.filter((p) => {
    if (p.kind !== 'foreignKey') return physical && names.has(p.element);
    const rel = doc.relationships.find((r) => r.id === p.element)!;
    const pin = rel.physicalization!.params!.fkColumns![Number(fromPointer(p.path).at(-2))]!;
    const key = keyOf(rel.id, pin.end, pin.attr);
    if (key === undefined || !names.has(key)) return false;
    // A pin that makes this foreign key share an attribute's column goes when that column gets another name.
    const shared = doc.physical.find((t) => t.realizes.includes(rel.to))?.columns.find((c) => c.name === p.name)?.realizes;
    return physical || (shared !== undefined && names.has(shared) && !pins.some((x) => x.kind === 'column' && x.element === shared));
  });
  const ops = [...renames, ...unpinOps(doc, gone)];
  const after = applyOps(doc, ops, modelKind, ctx);
  const tables = after.ok ? physicalize(after.doc, ctx.registry).physical : [];
  const split = splitTable(physicalize(doc, ctx.registry).physical, tables);
  if (split !== undefined) {
    const table = doc.physical.find((t) => t.name === split);
    const { line } = rowsById.find((x) => table?.columns.some((c) => c.realizes === x.target.id)) ?? rowsById[0]!;
    return {
      ok: false,
      errors: [{ line, message: `table ${split} would get more or fewer columns, because foreign keys share one of them. Give the attribute of that column and the keys it points to the same new name.` }],
    };
  }
  const linesOf = (d: Diagnostic): number[] => {
    if (all[d.opIndex ?? -1]) return [all[d.opIndex!]!.line];
    // A clash is reported for the table, with the name in quotes.
    const says = (x: { name: string }): boolean => d.message.toLowerCase().includes(`"${x.name.toLowerCase()}"`);
    const ids = tables.flatMap((t) => [...(says(t) ? [t.realizes[0]] : []), ...(t.realizes[0] === d.objectId ? t.columns.filter(says).map((c) => c.realizes) : [])]);
    const hits = all.filter((n) => ids.includes(n.target.id));
    return [...new Set((hits.length ? hits : all.filter((n) => n.target.id === d.objectId)).map((n) => n.line))];
  };
  return { ok: true, ops, linesOf, names: all, pinned: physical ? [] : each.flatMap((e) => e.pinned) };
}
