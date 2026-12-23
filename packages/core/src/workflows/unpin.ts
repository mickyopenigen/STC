import type { ModelDoc, ModelOp, PhysicalObject } from '@stc/schema';
import { applyOps } from '../doc/engine.js';
import type { OpContext } from '../doc/kind.js';
import { modelKind } from '../model/kind.js';
import { physicalize } from '../physicalize/engine.js';
import { namePins, unpinOps, type NamePin } from '../physicalize/pins.js';
import { fkMappings } from '../query/index.js';
import { diag, type Diagnostic } from '../validate/codes.js';

export interface UnpinResult {
  /** Ordinary ops, to apply as one batch. */
  ops: ModelOp[];
  unpinned: NamePin[];
  /** Pins left in place because no valid physical layer can be generated without them, e.g. two columns would share a name. */
  kept: { pin: NamePin; errors: Diagnostic[] }[];
}

/**
 * The pins that `ids` cover: for an object its table's and those of every column in it, for an attribute its column's,
 * for a relationship its link table's and FK columns'.
 */
export function pinsOf(model: ModelDoc, ids: readonly string[]): NamePin[] {
  const wanted = new Set(ids);
  const links = fkMappings(model);
  const inTable = (p: NamePin): boolean => {
    const m = p.kind === 'foreignKey' ? links.get(p.element) : undefined;
    return !!m && !m.bridge && wanted.has(model.relationships.find((r) => r.id === p.element)!.to);
  };
  // An object holds its columns' pins, so its ID is their target.
  return namePins(model).filter((p) => wanted.has(p.element) || wanted.has(p.target) || inTable(p));
}

/** The first table that has more or fewer columns after a change of names: a shared name can be what makes foreign keys share a column. */
export function splitTable(before: readonly PhysicalObject[], after: readonly PhysicalObject[]): string | undefined {
  const count = new Map(after.map((t) => [t.id, t.columns.length]));
  return before.find((t) => (count.get(t.id) ?? t.columns.length) !== t.columns.length)?.name;
}

/**
 * Lets pinned names follow the logical names again: those of one element (an object's table, an attribute's column, a
 * relationship's link table and FK columns), the given pins, or the whole model's without `only`. The ops never add a
 * clash or a column: a pin the model needs is kept and reported.
 */
export function unpinNames(model: ModelDoc, only?: string | readonly NamePin[], ctx: OpContext = {}): UnpinResult {
  const paths = typeof only === 'object' ? new Set(only.map((p) => p.path)) : undefined;
  const all = namePins(model).filter((p) => only === undefined || p.element === only || paths?.has(p.path));
  const tables = physicalize(model, ctx.registry).physical;
  const gone = new Set<NamePin>();
  const kept = new Map<NamePin, Diagnostic[]>();
  const without = (pins: readonly NamePin[]): ModelOp[] => unpinOps(model, all.filter((p) => gone.has(p) || pins.includes(p)));
  const failures = (pins: readonly NamePin[]): Diagnostic[] => {
    const r = applyOps(model, without(pins), modelKind, ctx);
    if (!r.ok) return r.errors;
    const p = physicalize(r.doc, ctx.registry);
    const errors = p.diagnostics.filter((d) => d.severity === 'error');
    const split = errors.length ? undefined : splitTable(tables, p.physical);
    if (split === undefined) return errors;
    const [{ path, element, name }] = pins as [NamePin];
    return [diag('NAMING_VIOLATION', path, element, `Without the name "${name}", foreign keys that share a column in table ${split} would get one each.`)];
  };
  // Halve a failing group until the pins to keep are found.
  // shortcut: about log2(pins) physicalize runs per kept pin; find the clashing names directly if big imports get slow.
  const drop = (pins: readonly NamePin[]): void => {
    const errors = pins.length ? failures(pins) : [];
    if (!errors.length) {
      for (const p of pins) {
        gone.add(p);
        kept.delete(p);
      }
    } else if (pins.length === 1) kept.set(pins[0]!, errors);
    else {
      const half = Math.ceil(pins.length / 2);
      drop(pins.slice(0, half));
      drop(pins.slice(half));
    }
  };
  drop(all);
  // A name can come free once a later pin is gone, so retry while that helps.
  for (let before = 0; kept.size && gone.size > before; ) {
    before = gone.size;
    drop([...kept.keys()]);
  }
  return { ops: without([]), unpinned: all.filter((p) => gone.has(p)), kept: all.flatMap((pin) => (kept.has(pin) ? [{ pin, errors: kept.get(pin)! }] : [])) };
}
