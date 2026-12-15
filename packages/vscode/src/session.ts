// Host side of the canvas protocol (ARCHITECTURE §9, Decision 11), free of the `vscode` module so it is unit-tested.
// The TextDocument is the source of truth: the canvas sends op batches, the host applies them through core and
// writes the result back as one minimal edit (one undo step), then posts fresh state.
import { applyText, load, modelKind, validateText, type RegistryView } from '@stc/core';
import type { CanvasToHost, HostToCanvas, StateMessage } from '@stc/canvas';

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
  const diagnostics = validateText('model', text, { gate: 'validate', registry });
  return {
    type: 'state',
    version,
    doc: loaded.ok ? loaded.doc : null,
    diagnostics,
    ...(registry ? { registry: registry.doc } : {}),
    physicalStale: diagnostics.some((d) => d.code === 'PHYSICAL_DRIFT' || d.code === 'PHYSICAL_ENGINE_VERSION'),
  };
}

/** The smallest single replacement turning `a` into `b`: trims the common prefix and suffix. */
export function minimalEdit(a: string, b: string): { start: number; end: number; text: string } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { start, end: a.length - tail, text: b.slice(start, b.length - tail) };
}

export class Session {
  /** Op batches run one at a time, so each sees the version the previous one produced. */
  private queue: Promise<void> = Promise.resolve();
  private postedVersion = -1;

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
  }

  /** For (debounced) document changes: skips the version an op batch already posted (the canvas's own echo). */
  async refresh(): Promise<void> {
    if (this.doc.version !== this.postedVersion) await this.postState();
  }

  /** Handles one canvas message; resolves once its effects (edit, posts) are done. */
  receive(message: CanvasToHost): Promise<void> {
    if (message.type === 'ready') return this.postState();
    if (message.type !== 'ops') return Promise.resolve();
    this.queue = this.queue.then(() => this.applyBatch(message.ops, message.baseVersion));
    return this.queue;
  }

  private async applyBatch(ops: unknown, baseVersion: number): Promise<void> {
    if (baseVersion !== this.doc.version) {
      this.post({ type: 'rejected', baseVersion, diagnostics: [] });
      return this.postState();
    }
    const registry = await this.registry();
    const text = this.doc.getText();
    if (this.doc.version !== baseVersion) return this.applyBatch(ops, baseVersion);
    // Batch errors point into the op batch, not the text, so they carry no range.
    const r = applyText('model', text, ops, { registry });
    if (!r.ok) return this.post({ type: 'rejected', baseVersion, diagnostics: r.errors });
    if (!r.changed) return;
    const e = minimalEdit(text, r.text);
    if (!(await this.doc.edit(e.start, e.end, e.text))) this.post({ type: 'rejected', baseVersion, diagnostics: [] });
    await this.postState();
  }
}
