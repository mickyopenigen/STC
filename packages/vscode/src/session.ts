// Host side of the canvas protocol (ARCHITECTURE §9, Decision 11), free of the `vscode` module so it is unit-tested.
// The TextDocument is the source of truth: the canvas sends op batches, the host applies them through core and
// writes the result back as one minimal edit (one undo step), then posts fresh state.
import { applyModelText, CODES, load, modelKind, renameMany, validateText, type Diagnostic, type NameRow, type RegistryView } from '@stc/core';
import { vvlUsesElsewhere } from '@stc/core/query';
import { problemText } from '@stc/canvas/problems';
import type { CanvasToHost, GhostObject, HostToCanvas, ImportedVvl, RenamedMessage, ShowMessage, StateMessage } from '@stc/canvas';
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
  const usesElsewhere = loaded.ok && registry ? vvlUsesElsewhere(loaded.doc, registry) : [];
  return {
    type: 'state',
    version,
    doc: loaded.ok ? loaded.doc : null,
    diagnostics,
    ...(registry ? { registry: registry.doc } : {}),
    physicalStale: diagnostics.some((d) => d.code === 'PHYSICAL_DRIFT' || d.code === 'PHYSICAL_ENGINE_VERSION'),
    ...(ghosts.length ? { ghosts } : {}),
    ...(importedVvls.length ? { importedVvls } : {}),
    ...(usesElsewhere.length ? { vvlUsesElsewhere: usesElsewhere } : {}),
  };
}

/** Fills each diagnostic's missing `hint` with its code's generic fix text. */
export const withHints = (diags: Diagnostic[]): Diagnostic[] => diags.map((d) => (d.hint ? d : { ...d, hint: CODES[d.code].fix }));

/** The first of `errors` for a notification, in the canvas's words: names, not ids. `text` is the model they are about. */
export function errorText(text: string, errors: readonly Diagnostic[]): string {
  const loaded = load(text, modelKind);
  return loaded.ok ? problemText(loaded.doc, errors[0]!) : errors[0]!.message;
}

/** Objects of other registry models that this model's diagrams place or registry links join (the landscape names them), sorted by ref. */
export function ghostsFor(doc: ModelDoc, registry: RegistryView): GhostObject[] {
  const placed = doc.diagrams.flatMap((d) => d.nodes.map((n) => n.ref)).filter((r) => r.includes(':'));
  const linked = registry.doc.links.flatMap((l) => [l.from, l.to]).filter((r) => !r.startsWith(`${doc.model.id}:`));
  const refs = [...new Set([...placed, ...linked])].sort();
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

/**
 * The one edit an op batch makes to `text` (null when nothing changes): ops through core, re-physicalized after a
 * logical batch or when `physicalize` (a Fix's flag) (D63). Shared by canvas batches and Problems-panel quick fixes.
 * A physicalize refusal leaves the logical edit standing and validation surfaces the problem; with 'required' it
 * refuses the batch.
 */
export function batchEdit(
  text: string,
  ops: unknown,
  registry?: RegistryView,
  physicalize: boolean | 'required' = false,
): { ok: true; edit: ReturnType<typeof minimalEdit> | null } | { ok: false; errors: Diagnostic[] } {
  const r = applyModelText(text, ops, { registry }, physicalize);
  if (!r.ok) return r;
  return { ok: true, edit: r.changed ? minimalEdit(text, r.text) : null };
}

export class Session {
  /** Op batches run one at a time, so each sees the version the previous one produced. */
  private queue: Promise<void> = Promise.resolve();
  private postedVersion = -1;
  private last: StateMessage | undefined;
  private pendingView: ShowMessage['view'] | undefined;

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
    this.last = buildState(this.doc.getText(), version, registry);
    this.post(this.last);
    if (this.pendingView) this.show(this.pendingView);
  }

  /** Asks the canvas for a view; held until the canvas has had its first state. */
  show(view: ShowMessage['view']): void {
    this.pendingView = this.postedVersion < 0 ? view : undefined;
    if (!this.pendingView) this.post({ type: 'show', view });
  }

  /** For (debounced) document changes: skips the version an op batch already posted (the canvas's own echo). */
  async refresh(): Promise<void> {
    if (this.doc.version !== this.postedVersion) await this.postState();
  }

  /** Another model or the registry changed: posts state again only when that changes who uses this model's lists. */
  async refreshUses(): Promise<void> {
    if (!this.last?.doc) return;
    const registry = await this.registry();
    const uses = registry ? vvlUsesElsewhere(this.last.doc, registry) : [];
    if (JSON.stringify(uses) !== JSON.stringify(this.last.vvlUsesElsewhere ?? [])) await this.postState();
  }

  /** Resolves once every edit received so far is in the document. */
  idle(): Promise<void> {
    return this.queue;
  }

  /** Handles one canvas message; resolves once its effects (edit, posts) are done. */
  receive(message: CanvasToHost): Promise<void> {
    if (message.type === 'ready') return this.postState();
    if (message.type !== 'ops' && message.type !== 'renameAll') return Promise.resolve();
    this.queue = this.queue.then(() =>
      message.type === 'renameAll' ? this.renameAll(message.rows, message.baseVersion) : this.applyBatch(message.ops, message.baseVersion, message.physicalize),
    );
    return this.queue;
  }

  /** The table of names: core's rename batch (tables and columns follow) as one edit, or the errors by row and no edit. */
  private async renameAll(rows: readonly NameRow[], baseVersion: number): Promise<void> {
    const answer = (...errors: RenamedMessage['errors']) => this.post({ type: 'renamed', errors });
    const registry = await this.registry();
    const text = this.doc.getText();
    const loaded = load(text, modelKind);
    if (baseVersion !== this.doc.version || !loaded.ok) {
      answer({ message: 'The model changed in the meantime, so nothing was renamed. Try again.' });
      return this.postState();
    }
    const plan = renameMany(loaded.doc, rows, true, { registry });
    if (!plan.ok) return answer(...plan.errors);
    const r = batchEdit(text, plan.ops, registry, 'required');
    if (!r.ok) {
      const errors = r.errors.flatMap((d): RenamedMessage['errors'] => {
        const message = problemText(loaded.doc, d);
        const lines = plan.linesOf(d);
        return lines.length ? lines.map((line) => ({ line, message })) : [{ message }];
      });
      return answer(...errors);
    }
    if (r.edit && !(await this.doc.edit(r.edit.start, r.edit.end, r.edit.text))) answer({ message: 'The model could not be changed, so nothing was renamed. Try again.' });
    else answer();
    await this.postState();
  }

  private async applyBatch(ops: unknown, baseVersion: number, physicalize?: true | 'required'): Promise<void> {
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
