// Pure mapping of diagnostics onto canvas elements, for node/edge badges and the Problems drawer. Reads only.
import type { Diagnostic, Fix } from '@stc/core';
import { patternOf, rootOf } from '@stc/core/query';
import type { ModelDoc, ModelObject, Relationship } from '@stc/schema';
import type { Selection } from '../components/context.js';
import { FIELD_LABELS, KEY_KINDS, PATTERN_LABELS, objectParams, relationshipParams } from './fields.js';

export interface ProblemCounts {
  errors: number;
  warnings: number;
}

/** Where a diagnostic lands on the canvas. */
export interface ProblemTarget {
  /** Node or edge id that carries its badge (object, relationship or physical table); null for model-level ones. */
  element: string | null;
  /** Drawer group: the owning object, relationship or table, or 'Model'. */
  group: string;
  /** What a click selects, opening the properties panel at that object, attribute or relationship. */
  selection: Selection;
}

const PATH = /^\/(objects|relationships|physical)\/(\d+)(?:\/attributes\/(\d+))?/;

export function problemTarget(doc: ModelDoc, d: Diagnostic): ProblemTarget {
  const m = PATH.exec(d.path);
  if (m?.[1] === 'objects') {
    const o = doc.objects[Number(m[2])];
    const a = m[3] === undefined ? undefined : o?.attributes[Number(m[3])];
    if (o) return { element: o.id, group: o.name, selection: a ? { kind: 'attribute', id: a.id } : { kind: 'object', id: o.id } };
  }
  if (m?.[1] === 'relationships') {
    const r = doc.relationships[Number(m[2])];
    if (r) return { element: r.id, group: r.name, selection: { kind: 'relationship', id: r.id } };
  }
  if (m?.[1] === 'physical') {
    const t = doc.physical[Number(m[2])];
    if (t) return { element: t.id, group: t.name, selection: null };
  }
  // Rules that point outside an element (e.g. settings) may still name the object they concern.
  const o = doc.objects.find((x) => x.id === d.objectId);
  if (o) return { element: o.id, group: o.name, selection: { kind: 'object', id: o.id } };
  return { element: null, group: 'Model', selection: null };
}

/** The name behind a local id, or undefined: `Email (in Customer)` for an attribute, `customer.email` for a column. */
export function nameOf(doc: ModelDoc, id: string): string | undefined {
  const named = [...doc.objects, ...doc.vvls, ...doc.diagrams, ...doc.physical].find((x) => x.id === id);
  if (named) return named.name;
  const rel = doc.relationships.find((x) => x.id === id);
  if (rel) return `"${rel.name}"`; // quoted: a relationship's name often reads like part of the sentence
  for (const o of doc.objects) for (const a of o.attributes) if (a.id === id) return `${a.name} (in ${o.name})`;
  for (const t of doc.physical) for (const c of t.columns) if (c.id === id) return `${t.name}.${c.name}`;
  return undefined;
}

const PARAM_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  [relationshipParams, objectParams].flatMap((m) => Object.entries(m).flatMap(([k, p]) => [...Object.entries(p.fields ?? {}).map(([f, x]) => [f, x.title]), [k, p.title]])),
);
/** Sections whose key says nothing beside the name of the item in them. */
const UNNAMED: ReadonlySet<string> = new Set(['objects', 'relationships', 'vvls', 'diagrams', 'physical', 'attributes', 'params']);

/** Where a JSON pointer lands, in the panel's words: `Loan › Physicalization › Table name`. */
export function where(doc: ModelDoc, pointer: string): string {
  const keys = pointer.split('/').slice(1);
  const inParams = keys.includes('params');
  const label = (k: string): string => {
    if (k === 'settings') return 'Model settings';
    if (k === 'physicalization') return 'Physicalization';
    if (k === 'pattern' && keys.includes('physicalization')) return 'Pattern';
    return (inParams ? PARAM_LABELS[k] : FIELD_LABELS[k]) ?? k;
  };
  const out: string[] = [];
  let node: unknown = doc;
  for (const k of keys) {
    node = (node as Record<string, unknown> | undefined)?.[k];
    if (/^\d+$/.test(k)) {
      const name = (node as { name?: unknown } | undefined)?.name;
      if (typeof name === 'string' && !inParams) out.push(name);
    } else if (!UNNAMED.has(k) && !(k === 'physicalization' && keys.includes('history'))) out.push(label(k)); // Keep history sits outside Physicalization
  }
  return out.join(' › ') || 'Model';
}

const ID = /(?<![\w:/])(?:([a-z][\w-]*):)?((?:obj|att|rel|vvl|dgm|tbl|col)_[a-z0-9_]+)/g;
const POINTER = /(?<![\w/])\/(?:objects|relationships|vvls|diagrams|physical|settings|imports)(?:\/\w+)*/g;
/** `(D23)` and `(updateObject with ...)`: decision and op names mean nothing on the canvas. */
const JARGON = / \((?:D\d+|(?:add|update|remove|assign|set)[A-Z][^)]*)\)/g;

/** Core's words with names for this model's ids and field names for JSON pointers. An id with no name here stays, so nothing is hidden. */
export function withNames(doc: ModelDoc, text: string): string {
  return text
    .replace(JARGON, '')
    .replace(POINTER, (p) => where(doc, p))
    .replace(ID, (ref: string, model: string | undefined, id: string) => (model === undefined || model === doc.model.id ? nameOf(doc, id) : undefined) ?? ref);
}

/** A quick fix's button: names for ids, the panel's labels for physicalization params. */
export const fixTitle = (doc: ModelDoc, f: Fix): string =>
  f.physicalize && !f.ops.length ? 'Regenerate the tables' : withNames(doc, f.title).replace(/\b[a-z]+[A-Z]\w*\b/g, (k) => PARAM_LABELS[k] ?? k);

/** What a diagnostic says on the canvas: its own words when there are any, else core's with names. */
export const problemText = (doc: ModelDoc, d: Diagnostic): string => plainText(doc, d) ?? withNames(doc, d.message);

/** The remedy to show under problemText; undefined when the text already says it. */
export function problemHint(doc: ModelDoc, d: Diagnostic): string | undefined {
  if (plainText(doc, d)) return undefined;
  const { selection, group } = problemTarget(doc, d);
  // The logical name breaks the naming standard. A pinned name's hint already says what to pin, and a name used twice
  // (reported at the element, not its name) has its own remedy.
  if ((d.code === 'NAMING_VIOLATION' || d.code === 'NAMING_STYLE') && d.path.endsWith('/name') && !d.path.includes('/physicalization')) {
    if (selection?.kind === 'attribute') return `Rename the attribute, or set its column name in ${group} › Physicalization › ${objectParams.columns.title}.`;
    if (selection?.kind === 'object') return `Rename ${group}, or set ${group} › Physicalization › ${objectParams.tableName.title}.`;
  }
  return d.hint && withNames(doc, d.hint);
}

const KEY_KIND = `${objectParams.surrogateKey.title} › ${objectParams.surrogateKey.fields!.strategy!.title}`;

function relationshipText(doc: ModelDoc, d: Diagnostic, r: Relationship): string | undefined {
  const name = `"${r.name}"`;
  if (d.code === 'REL_ENDPOINT_MISSING') {
    const end = d.path.endsWith('/from') ? 'From' : 'To';
    return `${name}: the object in ${end} does not exist. Pick another in ${end}, or delete the relationship.`;
  }
  /** The parent that fits. Core gives no field for the end it means, so a link table's is named only when one end alone fits. */
  const only = (fits: (root: ModelObject) => boolean): string | undefined => {
    const ends = (r.cardinality === 'M:N' || r.physicalization?.pattern === 'bridge' ? [r.from, r.to] : [r.from]).flatMap((id) => doc.objects.filter((o) => o.id === id && fits(rootOf(o, doc.objects))));
    return ends.length === 1 ? ends[0]!.name : undefined;
  };
  if (d.code === 'PHYS_PARAM_INVALID' && /^\/relationships\/\d+$/.test(d.path)) {
    const parent = only((o) => !o.attributes.some((a) => a.keyRole === 'primary'));
    return parent && `${name} points to ${parent}, which has no key. On ${parent}, set Key to Primary on an attribute, or set ${KEY_KIND} under Physicalization.`;
  }
  if (d.code === 'SCD2_FK_BUSINESS_KEY') {
    const parent = only((o) => o.physicalization?.history === 'scd2');
    const child = doc.objects.find((o) => o.id === r.to);
    // Part of the child's key (D75): the business key is the right reference, so say how to join instead.
    if (parent && child?.attributes.some((a) => a.fkOf?.relationship === r.id && a.keyRole === 'primary')) {
      const join = rootOf(child, doc.objects).physicalization?.history === 'scd2'
        ? `both keep history, so to join them, match on the key and filter both tables to the same point in time.`
        : `${parent} keeps history, so its key repeats on every version. To join them, match on the key and pick ${parent}'s current version, or the one valid on a date.`;
      return `${name}: ${parent}'s key is part of ${child.name}'s key, and ${join}`;
    }
    return (
      parent &&
      `${name} points to ${parent} by its business key, but ${parent} keeps history, so that key repeats on every version. ` +
        `Set ${relationshipParams.fkReferences.title} to Surrogate key and check that ${parent} has one (${KEY_KIND}), or filter on the version dates when you join.`
    );
  }
  if (d.code !== 'PHYS_PARAM_IGNORED') return undefined;
  if (d.path.endsWith('/params/tableName')) return `${name}: ${relationshipParams.tableName.title} only applies to a relationship with its own link table, so it is ignored. Clear it.`;
  if (d.path.endsWith('/params/auditColumns')) return `${name}: ${relationshipParams.auditColumns.title} only apply to a relationship with its own link table, so they are ignored. Clear them.`;
  return undefined;
}

/** Diagnostics about the generated tables: which one is out of date, and what to run. */
function physicalText(doc: ModelDoc, d: Diagnostic): string {
  // Core offers the regenerate fix only when nothing blocks it (#117).
  const run = d.fixes?.length ? 'Run STC: Physicalize to regenerate the tables.' : "Fix this model's errors first, then run STC: Physicalize.";
  if (d.code === 'PHYSICAL_ENGINE_VERSION') return `Some tables were generated by another version of STC. ${run}`;
  const id = d.objectId ?? '';
  const known = nameOf(doc, id);
  if (known) return `${id.startsWith('col_') ? 'Column' : 'Table'} ${known} does not match the logical model. ${run}`;
  // Not stored yet, so there is no name to read; the id is made from one.
  const table = doc.physical[Number(d.path.split('/')[2])];
  if (table && id.startsWith('col_')) return `Table ${table.name} has no column ${id.slice(id.indexOf('__') + 2)} yet. ${run}`;
  const [slug = '', column] = id.replace(/^(tbl|col)_/, '').split(/__(.*)/s);
  const what = nameOf(doc, `obj_${slug}`) ?? nameOf(doc, `rel_${slug}`) ?? slug;
  return column ? `There is no column ${column} yet, because ${what} has no table. ${run}` : `There is no table for ${what} yet. ${run}`;
}

/**
 * Diagnostics in the canvas's plain words (#152, #207): "kind" for subtype, the "Store kinds as" names for the
 * subtype.* patterns, names for ids, and the panel field to change. Picked by code and path, never by core's wording.
 * The codes are unchanged; anything else returns undefined (problemText then uses core's message, with names).
 */
export function plainText(doc: ModelDoc, d: Diagnostic): string | undefined {
  if (d.code === 'PHYSICAL_DRIFT' || d.code === 'PHYSICAL_ENGINE_VERSION') return physicalText(doc, d);
  const r = doc.relationships.find((x) => x.id === d.objectId);
  if (r) return relationshipText(doc, d, r);
  if (d.code === 'VVL_UNKNOWN') {
    const attr = nameOf(doc, d.objectId ?? '');
    return attr && `${attr}: its code list does not exist. Pick another in Code list, or (none).`;
  }
  const o = doc.objects.find((x) => x.id === d.objectId);
  if (!o) return undefined;
  if (d.code === 'TAG_UNDECLARED') {
    const tag = o.tags?.[Number(d.path.split('/').pop())] ?? '';
    return `${o.name}: the tag "${tag}" is not in this model's list of tags. Check its spelling, or add it to the list in the model's settings.`;
  }
  const realized = o.realizes?.[Number(d.path.split('/').pop())];
  if (d.code === 'REALIZES_LAYER_INVALID' && realized)
    return `${o.name} implements ${nameOf(doc, realized) ?? realized}, but usually a logical object implements a conceptual one. Check Implements on ${o.name}.`;
  if (d.code === 'REALIZES_CYCLE' && realized) return `${o.name} implements itself through ${nameOf(doc, realized) ?? realized}. Remove one of them from Implements.`;
  if (d.code === 'SUPERTYPE_INVALID') return `${o.name}: "Is a kind of" must name an existing object, and kinds cannot loop back to themselves. Pick another object, or Nothing (standalone).`;
  const supOf = doc.objects.find((x) => x.id === o.supertype);
  // D70: the root of the kind tree decides how every level is stored.
  const root = rootOf(o, doc.objects);
  // A kind, at any level, with its own pattern: only the root may choose how kinds are stored (#164, D70).
  if (d.code === 'PHYS_PARAM_INVALID' && d.path.endsWith('/physicalization/pattern') && root !== o && supOf && o.physicalization?.pattern !== '1:1') {
    const decides = root === supOf ? `${root.name}'s settings decide how it is stored` : `${root.name} decides how every kind below it is stored`;
    return patternOf(root, doc.objects).startsWith('subtype.')
      ? `${o.name} is a kind of ${supOf.name}, so ${decides}; it cannot have its own pattern. Reset it to stored with ${root.name}.`
      : `${o.name} is a kind of ${supOf.name}, so ${decides}; it cannot have its own pattern. Reset it, and choose how kinds are stored on ${root.name}.`;
  }
  if (d.code === 'TABLE_NO_COLUMNS')
    return `${o.name} has no attributes, so its table would have no columns. Add an attribute, or ${root === o ? 'if it is a kind of another object, choose that in "Is a kind of"' : `set Pattern on ${root.name} to "${PATTERN_LABELS['subtype.split']}", so ${o.name} gets its key`}.`;
  // The one PHYS_PARAM_INVALID at the object itself: a table per kind, and no key to link the kinds by. With history only a business key will do (D68).
  if (d.code === 'PHYS_PARAM_INVALID' && d.path === `/objects/${doc.objects.indexOf(o)}` && patternOf(root, doc.objects) === 'subtype.split')
    return o.physicalization?.history === 'scd2'
      ? `${o.name} keeps history, so each of its kinds links to it by its key, and it has none. Set Key to Primary on an attribute, or set Keep history to No.`
      : `Each kind of ${o.name} links to it by its key, and it has none. Set Key to Primary on an attribute, or set ${KEY_KIND} under Physicalization.`;
  if (d.path.endsWith('surrogateKey/strategy')) {
    // No Hash here: without a business key there is nothing for the hash to cover (D81).
    if (d.code === 'PHYS_PARAM_INVALID') return `${o.name} keeps history but has no key, so its versions cannot be told apart. Set Key to Primary on an attribute, or set ${KEY_KIND} to ${KEY_KINDS.identity} or ${KEY_KINDS.uuid}.`;
    if (d.code === 'SCD2_NO_SURROGATE') return `${o.name} keeps history without a surrogate key, so its key repeats on every version. To give each version its own key, set ${KEY_KIND} to ${KEY_KINDS.identity}, ${KEY_KINDS.uuid} or ${KEY_KINDS.hash}.`;
  }
  if (d.code !== 'PHYS_PARAM_IGNORED') return undefined;
  if (d.path.endsWith('/physicalization/pattern')) return `${o.name} has no kinds, so its "Store kinds as" setting is ignored and it is stored in its own table. Reset it, or make another object a kind of ${o.name}.`;
  if (d.path.endsWith('/params/discriminatorColumn')) return `${o.name}: Kind column name only applies when kinds are stored as one table for all kinds, so it is ignored. Clear it.`;
  if (d.path.endsWith('/params/scd2')) return `${o.name}: ${objectParams.scd2.title} only apply when it keeps history, so they are ignored. Clear them, or set Keep history to "Keep every version (SCD2)".`;
  if (root === o) return undefined;
  const sup = root.name;
  const rolled = `${o.name} is stored in ${sup}'s table (one table for all kinds)`;
  if (d.path.endsWith('/physicalization/history')) return `${rolled}, so ${sup}'s Keep history setting decides for it. Set Keep history to No on ${o.name}.`;
  if (d.path.endsWith('/physicalization/params')) return `${rolled}, so only its column names can be changed. Clear its other settings.`;
  if (d.path.endsWith('/params/surrogateKey')) return `${o.name} shares ${sup}'s key, so it cannot have its own surrogate key. Clear it.`;
  return undefined;
}

/** Error and warning counts per node/edge id. */
export function problemCounts(doc: ModelDoc, diags: readonly Diagnostic[]): Map<string, ProblemCounts> {
  const out = new Map<string, ProblemCounts>();
  for (const d of diags) {
    const id = problemTarget(doc, d).element;
    if (!id || d.severity === 'info') continue;
    const c = out.get(id) ?? { errors: 0, warnings: 0 };
    c[d.severity === 'error' ? 'errors' : 'warnings']++;
    out.set(id, c);
  }
  return out;
}

/**
 * Whether the Problems drawer opens by itself: when there are errors, except for objects that have no attributes yet
 * (D78). Every new object starts that way, and the drawer would cover it; its badge and the drawer's count still show.
 */
export function opensProblems(diagnostics: readonly Diagnostic[]): boolean {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const empty = errors.some((d) => d.code === 'TABLE_NO_COLUMNS');
  return errors.some((d) => !(empty && (d.code === 'TABLE_NO_COLUMNS' || d.code === 'PHYSICAL_DRIFT')));
}
