// Host side of the canvas protocol (ARCHITECTURE §9, Decision 11), free of the `vscode` module so it is unit-tested.
// The TextDocument is the source of truth: the canvas sends op batches, the host applies them through core and
// writes the result back as one minimal edit (one undo step), then posts fresh state.
import { applyText, CODES, load, modelKind, physicalizeText, validateText, type Diagnostic, type RegistryView } from '@stc/core';
import type { CanvasToHost, GhostObject, HostToCanvas, ImportedVvl, StateMessage } from '@stc/canvas';
import type { ModelDoc } from '@stc/schema';

/** The parts of a TextDocument a session needs. */
export interface SessionDoc {
  readonly version: number;
  getText(): string;
  /** Replaces the UTF-16 offsets [start, end) with `text` as one WorkspaceEdit, then saves (D52). */
  edit(start: number, end: number, text: string): Promise<boolean>;
}

/**
 * Parses and validates `text` for the canvas. `doc` is null when the text does not load (editing is then off).
 * Diagnostics carry no line ranges: the canvas does not use them, and the pointer-map parse costs ~100 ms at the
 * P1 target size, so the extension adds them for the Problems panel after posting.
 */
export function buildState(text: string, version: number, registry?: RegistryView): StateMessage {
  const loaded = load(text, modelKind);
  // Every diagnostic carries a hint (the code's generic fix when core has no specific one), for Problems and the canvas.
  const diagnostics = withHints(validateText('model', text, { gate: 'validate', registry }));
  const ghosts = loaded.ok && registry ? ghostsFor(loaded.doc, registry) : [];
  const importedVvls = loaded.ok && registry ? importedVvlsFor(loaded.doc, registry) : [];
  return {
    type: 'state',
    version,
    doc: loaded.ok ? loaded.doc : null,
    diagnostics,
    ...(registry ? { registry: registry.doc } : {}),
    physicalStale: diagnostics.some((d) => d.code === 'PHYSICAL_DRIFT' || d.code === 'PHYSICAL_ENGINE_VERSION'),
    ...(ghosts.length ? { ghosts } : {}),
    ...(importedVvls.length ? { importedVvls } : {}),
  };
}

/** Fills each diagnostic's missing `hint` with its code's generic fix text. */
export const withHints = (diags: Diagnostic[]): Diagnostic[] => diags.map((d) => (d.hint ? d : { ...d, hint: CODES[d.code].fix }));

/** Objects of other registry models that this model's diagrams place (`<modelId>:<objectId>`), sorted by ref. */
export function ghostsFor(doc: ModelDoc, registry: RegistryView): GhostObject[] {
  const refs = [...new Set(doc.diagrams.flatMap((d) => d.nodes.map((n) => n.ref)).filter((r) => r.includes(':')))].sort();
  return refs.flatMap((ref) => {
    const at = ref.indexOf(':');
    const objects = registry.model(ref.slice(0, at))?.objects ?? [];
    const i = objects.findIndex((o) => o.id === ref.slice(at + 1));
    return i < 0 ? [] : [{ ref, object: objects[i]!, path: `/objects/${i}` }];
  });
}

/** VVLs this model imports, in import order. One the registry cannot resolve is left out (the validator reports it). */
export function importedVvlsFor(doc: ModelDoc, registry: RegistryView): ImportedVvl[] {
  return doc.imports.flatMap((imp) => {
    const source = registry.model(imp.model);
    return imp.vvls.flatMap((id) => {
      const i = source?.vvls.findIndex((v) => v.id === id) ?? -1;
      return i < 0 ? [] : [{ ref: `${imp.model}:${id}`, modelName: source!.model.name, vvl: source!.vvls[i]!, path: `/vvls/${i}` }];
    });
  });
}

/** The smallest single replacement turning `a` into `b`: trims the common prefix and suffix. */
export function minimalEdit(a: string, b: string): { start: number; end: number; text: string } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { start, end: a.length - tail, text: b.slice(start, b.length - tail) };
}

const LAYOUT_OPS = new Set(['setLayout', 'addDiagram', 'updateDiagram', 'removeDiagram']);
/** An updateObject that only sets or clears tags: tags pick diagram membership (D66) and never reach the physical layer. */
const tagsOnly = (o: { op: string; set?: object; unset?: string[] }): boolean =>
  o.op === 'updateObject' && Object.keys(o.set ?? {}).every((k) => k === 'tags') && (o.unset ?? []).every((k) => k === 'tags');
/** True when every op touches only diagrams or object tags, so the batch cannot change the physical layer. */
export const layoutOnly = (ops: readonly { op: string }[]): boolean => ops.every((o) => LAYOUT_OPS.has(o.op) || tagsOnly(o));

/**
 * The editor re-physicalizes after every logical batch (D63, clarifying D25), so drift never reaches the user.
 * If physicalize refuses, the logical text stands and validation surfaces the problem (ARCHITECTURE Decision 4).
 */
export function withPhysical(text: string, ops: readonly { op: string }[], registry?: RegistryView, force = false): string {
  if (!force && layoutOnly(ops)) return text;
  const p = physicalizeText(text, { registry });
  return p.ok ? p.text : text;
}

/**
 * The one edit an op batch makes to `text` (null when nothing changes): ops through core, then physicalize after a
 * logical batch or when `physicalize` (a Fix's flag). Shared by canvas batches and Problems-panel quick fixes.
 */
export function batchEdit(
  text: string,
  ops: unknown,
  registry?: RegistryView,
  physicalize = false,
): { ok: true; edit: ReturnType<typeof minimalEdit> | null } | { ok: false; errors: Diagnostic[] } {
  const r = applyText('model', text, ops, { registry });
  if (!r.ok) return r;
  const next = withPhysical(r.text, ops as { op: string }[], registry, physicalize);
  return { ok: true, edit: next === text ? null : minimalEdit(text, next) };
}

export class Session {
  /** Op batches run one at a time, so each sees the version the previous one produced. */
  private queue: Promise<void> = Promise.resolve();
  private postedVersion = -1;
  private pendingLandscape = false;

  constructor(
    private readonly doc: SessionDoc,
    private readonly post: (message: HostToCanvas) => void,
    private readonly registry: () => Promise<RegistryView | undefined>,
  ) {}

  /** Posts state for the current text. */
  async postState(): Promise<void> {
    const registry = await this.registry();
    const version = this.doc.version;
    this.postedVersion = version;
    this.post(buildState(this.doc.getText(), version, registry));
    if (this.pendingLandscape) this.showLandscape();
  }

  /** Asks the canvas for the landscape view; held until the canvas has had its first state. */
  showLandscape(): void {
    this.pendingLandscape = this.postedVersion < 0;
    if (!this.pendingLandscape) this.post({ type: 'show', view: 'landscape' });
  }

  /** For (debounced) document changes: skips the version an op batch already posted (the canvas's own echo). */
  async refresh(): Promise<void> {
    if (this.doc.version !== this.postedVersion) await this.postState();
  }

  /** Handles one canvas message; resolves once its effects (edit, posts) are done. */
  receive(message: CanvasToHost): Promise<void> {
    if (message.type === 'ready') return this.postState();
    if (message.type !== 'ops') return Promise.resolve();
    this.queue = this.queue.then(() => this.applyBatch(message.ops, message.baseVersion, message.physicalize === true));
    return this.queue;
  }

  private async applyBatch(ops: unknown, baseVersion: number, physicalize: boolean): Promise<void> {
    if (baseVersion !== this.doc.version) {
      this.post({ type: 'rejected', baseVersion, diagnostics: [] });
      return this.postState();
    }
    const registry = await this.registry();
    const text = this.doc.getText();
    if (this.doc.version !== baseVersion) return this.applyBatch(ops, baseVersion, physicalize);
    // Batch errors point into the op batch, not the text, so they carry no range.
    const r = batchEdit(text, ops, registry, physicalize);
    if (!r.ok) return this.post({ type: 'rejected', baseVersion, diagnostics: withHints(r.errors) });
    if (!r.edit) return;
    const e = r.edit;
    if (!(await this.doc.edit(e.start, e.end, e.text))) this.post({ type: 'rejected', baseVersion, diagnostics: [] });
    await this.postState();
  }
}
