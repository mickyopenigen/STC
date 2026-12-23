// One-line edits by name (#225, `stc rename` and `stc set`): find an element, build the ops `stc apply` would take.
import { schemas, validateModelOps, type Attribute, type ModelDoc, type ModelOp } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import { physicalName, tableName } from '../physicalize/naming.js';
import { namePins, unpinOps, type NamePin } from '../physicalize/pins.js';
import { fromPointer } from '../validate/codes.js';

export interface EditTarget {
  kind: 'object' | 'attribute' | 'relationship' | 'code list';
  id: string;
  /** The name; an attribute's is `<object name>.<attribute name>`. */
  label: string;
  element: { id: string; name: string };
}

const UPDATE_OP = { object: 'updateObject', attribute: 'updateAttribute', relationship: 'updateRelationship', 'code list': 'updateVvl' } as const;

/** Every element `ref` names: the one with that ID, else all with that exact name (`Name`, or `Object.Attribute`). */
export function findTargets(doc: ModelDoc, ref: string): EditTarget[] {
  const all: EditTarget[] = [
    ...doc.objects.flatMap((o): EditTarget[] => [
      { kind: 'object', id: o.id, label: o.name, element: o },
      ...o.attributes.map((a): EditTarget => ({ kind: 'attribute', id: a.id, label: `${o.name}.${a.name}`, element: a })),
    ]),
    ...doc.relationships.map((r): EditTarget => ({ kind: 'relationship', id: r.id, label: r.name, element: r })),
    ...doc.vvls.map((v): EditTarget => ({ kind: 'code list', id: v.id, label: v.name, element: v })),
  ];
  const byId = all.find((t) => t.id === ref);
  return byId ? [byId] : all.filter((t) => t.element.name === ref || t.label === ref);
}

/**
 * The ops that rename `target`, and the pinned table or column names that differ from the ones the new name would
 * generate. With `physical` those pins go too. FK column pins stay: their names never come from the relationship's.
 */
export function renameOps(doc: ModelDoc, target: EditTarget, name: string, physical: boolean): { ops: ModelOp[]; pinned: NamePin[] } {
  const pins = namePins(doc).filter((p) => p.element === target.id && p.kind !== 'foreignKey');
  const generated = (p: NamePin): string => (p.kind === 'table' ? tableName : physicalName)(name, doc.settings.namingStandard);
  return {
    ops: [{ op: UPDATE_OP[target.kind], id: target.id, set: { name } } as ModelOp, ...(physical ? unpinOps(doc, pins) : [])],
    pinned: pins.filter((p) => p.name !== generated(p)),
  };
}

interface Json {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  items?: Json;
  properties?: Record<string, Json>;
  allOf?: Json[];
}
const defs = (name: 'ops' | 'model'): Record<string, Json> => schemas[name].$defs as Record<string, Json>;
/** Every $ref reachable from an update op's `set` points at a model $def. */
const deref = (s: Json): Json => (s.$ref ? deref(defs('model')[s.$ref.split('/').pop()!]!) : s);
const fieldsOf = (s: Json): Record<string, Json> => Object.assign({}, ...(s.allOf ?? []).map((x) => fieldsOf(deref(x))), s.properties) as Record<string, Json>;
const types = (s: Json): string[] => [s.type ?? []].flat();
/** Writable as plain text: a scalar, or a list of them. */
const isPlain = (s: Json): boolean => (types(s).includes('array') ? isPlain(deref(s.items ?? {})) : !!s.enum || (types(s).length > 0 && !types(s).includes('object')));

export interface OpSummary {
  op: string;
  required: string[];
  optional: string[];
  /** The names that go in `set` or `fields`. */
  inside?: { key: 'set' | 'fields'; names: string[] };
}

/** Every op `stc apply` takes on a model or registry file, with its fields, from the op schema. */
export function describeOps(kind: 'model' | 'registry'): OpSummary[] {
  return (defs('ops')[`${kind}Op`] as { oneOf: Json[] }).oneOf.map((ref) => {
    const { properties = {}, required = [] } = defs('ops')[ref.$ref!.split('/').pop()!] as Json & { required?: string[] };
    const key = (['set', 'fields'] as const).find((k) => properties[k]);
    return {
      op: (properties.op as { const?: string }).const!,
      required: required.filter((k) => k !== 'op'),
      optional: Object.keys(properties).filter((k) => !required.includes(k)),
      ...(key && { inside: { key, names: Object.keys(fieldsOf(deref(properties[key]!))) } }),
    };
  });
}

const isNumber = (v: string): boolean => /^[+-]?\d+(\.\d+)?$/.test(v);

/** `text` as the type the schema wants; text that does not fit stays a string, for the op schema to reject. */
function parseValue(text: string, s: Json, logicalType: string | undefined): unknown {
  const t = types(s);
  if (t.includes('array')) return [...new Set(text.split(',').map((x) => x.trim()).filter(Boolean))];
  // Min, max and default take text or a number: the attribute's own type decides. More than 15 digits would lose some as a number.
  if (t.includes('string')) {
    if (['integer', 'bigint', 'decimal'].includes(logicalType ?? '') && isNumber(text) && t.includes('number') && text.replace(/\D/g, '').length <= 15) return Number(text);
    return logicalType === 'boolean' && t.includes('boolean') && /^(true|false)$/.test(text) ? text === 'true' : text;
  }
  if (t.includes('boolean') && /^(true|false)$/.test(text)) return text === 'true';
  return (t.includes('integer') || t.includes('number')) && isNumber(text) ? Number(text) : text;
}

/**
 * The one update op that sets `values` (field -> text; empty text clears the field) on `target`. Fields and their
 * types come from the op schema, so a field added there is settable here. Errors are messages, one per bad field.
 */
export function setFieldsOp(target: EditTarget, values: Readonly<Record<string, string>>): { ok: true; op: ModelOp } | { ok: false; errors: string[] } {
  const op = UPDATE_OP[target.kind];
  const props = defs('ops')[`${op}Op`]!.properties!;
  const fields = fieldsOf(props.set!);
  const clearable = props.unset!.items!.enum!;
  // identifying is no field: the caller turns it into ops with setIdentifying (D75).
  const plain = Object.keys(fields).filter((k) => k !== 'name' && isPlain(deref(fields[k]!))).sort();
  const logicalType = values.logicalType ?? (target.element as Partial<Attribute>).logicalType;
  const errors: string[] = [];
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const [key, raw] of Object.entries(values)) {
    const text = raw.trim();
    if (key === 'name') errors.push('name: use stc rename to change a name.');
    else if (!Object.hasOwn(fields, key))
      errors.push(`${key} is not a field stc set can change on the ${target.kind} ${target.label}. Fields: ${[...plain, ...(target.kind === 'relationship' ? ['identifying'] : [])].sort().join(', ')}. For anything else use stc apply (stc schema ops has the format).`);
    else if (text === '') {
      if (clearable.includes(key)) unset.push(key);
      else errors.push(`${key} is required, so it cannot be cleared.`);
    } else if (!plain.includes(key)) errors.push(`${key} has several parts, so it does not fit in ${key}=value. Set it with stc apply (stc schema ops has the format).`);
    else set[key] = parseValue(text, deref(fields[key]!), logicalType);
  }
  const out = { op, id: target.id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } as ModelOp;
  // A bad value can also make Ajv call the fields beside it unevaluated, so keep the first error per bad field.
  const seen = new Set<string>();
  for (const d of schemaDiagnostics(validateModelOps, [out])) {
    const key = fromPointer(d.path)[2];
    if (key === undefined || seen.has(key) || d.message.includes('unevaluated')) continue;
    seen.add(key);
    errors.push(`${key}=${values[key]}: ${d.message}${/[.!]$/.test(d.message) ? '' : '.'}${allowed(deref(fields[key]!)) || (d.code === 'ID_FORMAT' ? ` ${d.hint}` : '')}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, op: out };
}

const allowed = (s: Json): string => (s.enum ? ` Use one of: ${s.enum.join(', ')}.` : types(s).includes('boolean') ? ' Use true or false.' : '');
