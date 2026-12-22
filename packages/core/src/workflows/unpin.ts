import type { ModelDoc, ModelOp } from '@stc/schema';
import { applyOps } from '../doc/engine.js';
import type { OpContext } from '../doc/kind.js';
import { modelKind } from '../model/kind.js';
import { physicalize } from '../physicalize/engine.js';
import { namePins, unpinOps, type NamePin } from '../physicalize/pins.js';
import type { Diagnostic } from '../validate/codes.js';

export interface UnpinResult {
  /** Ordinary ops, to apply as one batch. */
  ops: ModelOp[];
  unpinned: NamePin[];
  /** Pins left in place because no valid physical layer can be generated without them, e.g. two columns would share a name. */
  kept: { pin: NamePin; errors: Diagnostic[] }[];
}

/**
 * Lets pinned names follow the logical names again: those of one element (an object's table, an attribute's column, a
 * relationship's link table and FK columns), or of the whole model without `id`. The ops never add a clash: a pin
 * the model needs is kept and reported.
 */
export function unpinNames(model: ModelDoc, id?: string, ctx: OpContext = {}): UnpinResult {
  const all = namePins(model).filter((p) => id === undefined || p.element === id);
  const gone = new Set<NamePin>();
  const kept = new Map<NamePin, Diagnostic[]>();
  const without = (pins: readonly NamePin[]): ModelOp[] => unpinOps(model, all.filter((p) => gone.has(p) || pins.includes(p)));
  const failures = (pins: readonly NamePin[]): Diagnostic[] => {
    const r = applyOps(model, without(pins), modelKind, ctx);
    return r.ok ? physicalize(r.doc, ctx.registry).diagnostics.filter((d) => d.severity === 'error') : r.errors;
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
