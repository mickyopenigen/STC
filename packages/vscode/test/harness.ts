// P1 parity harness (ARCHITECTURE Test plan, P1 criterion 2): the real canvas webview root (`App`) wired to the real
// host `Session` over a TextDocument stand-in, inside a temp copy of examples/retail-lending. Every op batch the
// canvas posts is checked against `stc apply` (the CLI command layer, on its own temp copy) for the same ops.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { App, type CanvasToHost, type HostToCanvas, type OpsMessage } from '@stc/canvas';
import { createNodeHost, runCli } from '@stc/cli';
import { layoutOnly, Session } from '../src/session.js';
import { workspaceRegistry } from '../src/registry.js';
import { FakeDoc, MODELS } from './fake.js';

/**
 * Runs `stc apply <rel> ops.json` on a fresh copy of the examples whose `rel` holds `text`, then, unless the batch is
 * layout-only, `stc physicalize <rel>` (the editor re-physicalizes, D63; a refusal leaves the file); returns the file after.
 */
export async function stcApply(rel: string, text: string, ops: unknown): Promise<{ exitCode: number; text: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'stc-parity-cli-'));
  try {
    cpSync(MODELS, dir, { recursive: true });
    writeFileSync(join(dir, rel), text);
    writeFileSync(join(dir, 'ops.json'), JSON.stringify(ops));
    const r = await runCli(['apply', rel, 'ops.json', '--json'], createNodeHost(dir));
    if (r.exitCode === 0 && !layoutOnly(ops as { op: string }[])) await runCli(['physicalize', rel, '--json'], createNodeHost(dir));
    return { exitCode: r.exitCode, text: readFileSync(join(dir, rel), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Mounts the canvas for `rel` (an example model, or `text` in its place) against a Session whose registry is read
 * the way the extension reads it: the open document wins over the file on disk.
 */
export async function mountCanvas(rel: string, text?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'stc-parity-host-'));
  cpSync(MODELS, dir, { recursive: true });
  const path = join(dir, rel);
  if (text !== undefined) writeFileSync(path, text);
  const doc = new FakeDoc(readFileSync(path, 'utf8'));
  const read = async (p: string) => {
    if (p === path) return doc.text;
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  };
  const received: HostToCanvas[] = [];
  const sent: CanvasToHost[] = [];
  let listener: (m: HostToCanvas) => void = () => {};
  const session = new Session(
    doc,
    (m) => {
      received.push(m);
      listener(m);
    },
    async () => (await workspaceRegistry(dirname(path), read))?.view,
  );
  let pending: Promise<void>[] = [];
  const host = {
    post(m: CanvasToHost) {
      sent.push(m);
      pending.push(session.receive(m));
    },
  };
  /** Lets every message the canvas posted reach the host and every answer reach the canvas. */
  const settle = async () => {
    while (pending.length) {
      const now = pending;
      pending = [];
      await Promise.all(now);
    }
  };
  let unmount!: () => void;
  await act(async () => {
    ({ unmount } = render(createElement(App, { host, subscribe: (l) => ((listener = l), () => (listener = () => {})) })));
    await settle();
  });

  /**
   * Runs one user action and asserts P1 criterion 2 for it: exactly one op batch is posted, and the document text
   * afterwards equals what `stc apply` writes for that batch on the text before. Returns the batch.
   */
  async function action(run: () => unknown): Promise<OpsMessage> {
    const before = doc.text;
    const from = sent.length;
    await act(async () => {
      await run();
      await settle();
    });
    const batches = sent.slice(from).filter((m): m is OpsMessage => m.type === 'ops');
    if (batches.length !== 1) throw new Error(`expected exactly one op batch, got ${batches.length}: ${JSON.stringify(batches)}`);
    const cli = await stcApply(rel, before, batches[0]!.ops);
    if (cli.exitCode !== 0) throw new Error(`stc apply exited ${cli.exitCode} for ${JSON.stringify(batches[0]!.ops)}`);
    if (doc.text !== cli.text) throw new Error(`host text differs from stc apply + physicalize for ${JSON.stringify(batches[0]!.ops)}`);
    return batches[0]!;
  }

  /** Delivers a host-side change (text edit, undo, checkout) the way the extension does: a refresh after it. */
  async function external(change: () => void): Promise<void> {
    await act(async () => {
      change();
      await session.refresh();
    });
  }

  const cleanup = () => {
    unmount();
    rmSync(dir, { recursive: true, force: true });
  };
  return { doc, session, sent, received, action, external, settle, cleanup };
}
