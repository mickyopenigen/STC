import type { Clock } from '../util/rng.js';
import type { RegistryView } from '../registry/view.js';
import type { Diagnostic, Gate } from '../validate/codes.js';

/**
 * An array in the document whose order the serializer controls. `pointer` uses `*` for every array
 * index, e.g. '/objects/*\/attributes'. byId: sorted by idKey (code unit); preserve: author order.
 */
export interface CollectionSpec {
  readonly pointer: string;
  readonly idKey: string;
  readonly order: 'byId' | 'preserve';
}

/** Extended in later phases; an object so additions are not breaking. */
export interface OpContext {
  /** Without it, cross-model refs are REF_CROSS_UNCHECKED warnings; with it they must resolve. */
  registry?: RegistryView;
  /** Stamps provenance `createdAt` on ontology ops that omit it (P2). */
  clock?: Clock;
}

/** O: the op this def handles; All: the family's op union (an inverse may use any op in it). */
export interface OpDef<D, O, All = O> {
  op: O extends { op: infer K } ? K : never;
  /** Assign IDs (slug + numeric suffix). */
  resolve?(doc: D, op: O, ctx: OpContext): O;
  validate(doc: D, op: O, ctx: OpContext): Diagnostic[];
  /** Pure; must not mutate `doc`; may assume validate passed. */
  apply(doc: D, op: O, ctx: OpContext): D;
  /** Exact inverse computed from the pre-state. */
  inverse(before: D, op: O, ctx: OpContext): All[];
}

export type OpFamily<D, O extends { op: string }> = { readonly [K in O['op']]: OpDef<D, Extract<O, { op: K }>, O> };

export interface Rule<D> {
  readonly gates: readonly Gate[];
  check(doc: D, ctx: OpContext): Diagnostic[];
}

export interface DocumentKind<D, O extends { op: string }> {
  readonly kind: 'model' | 'registry' | 'ontology' | 'dq';
  /** Supported major versions; any minor of a supported major is read (D56). */
  readonly formatVersions: readonly string[];
  validateSchema(v: unknown): Diagnostic[];
  /** Rewrites an older 1.x shape into the current one before the schema check; errors when it cannot (D56). */
  upgrade?(v: unknown): { ok: true; value: unknown } | { ok: false; errors: Diagnostic[] };
  /** Top-level keys in this order; other top-level keys follow, sorted. */
  readonly sectionOrder: readonly string[];
  readonly collections: readonly CollectionSpec[];
  /** Pure: returns a new doc with layout snapped and set-like arrays sorted. */
  normalize(doc: D): D;
  readonly ops: OpFamily<D, O>;
  readonly rules: readonly Rule<D>[];
}
