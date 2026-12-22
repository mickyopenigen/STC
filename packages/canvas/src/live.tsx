// Live harness (`pnpm --filter @stc/canvas dev`, then /live.html): the canvas against a fake host that applies op
// batches the way the extension does, so the UI can be driven end to end in a plain browser (walkthrough/run.ts).
// `?model=customer` (any retail-lending model id) opens that example with the example registry instead of an empty model.
// Not part of the webview bundle. It reuses the extension's own Session (pure, no `vscode` module) rather than a copy,
// so version checks, rejected batches and re-physicalizing after logical batches (D63) behave exactly as in VS Code.
import '@xyflow/react/dist/style.css';
import './theme.css';
import { createRoot } from 'react-dom/client';
import { applyText, createRegistryView, load, modelKind, registryKind, slugify, type RegistryView } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { Session } from '../../vscode/src/session.js';
import { App } from './App.js';
import type { CanvasToHost, HostToCanvas } from './protocol.js';

// The retail-lending example files, by path under examples/retail-lending/models.
const files = Object.fromEntries(
  Object.entries(import.meta.glob<string>('../../../examples/retail-lending/models/**/*.json', { query: '?raw', import: 'default', eager: true })).map(([p, t]) => [p.replace(/^.*\/models\//, ''), t]),
);
const example = new URLSearchParams(location.search).get('model');
let registry: RegistryView | undefined;
let exampleText: string | undefined;
if (example) {
  const reg = load(files['registry.json']!, registryKind);
  if (!reg.ok) throw new Error('example registry does not load');
  const models = new Map(reg.doc.models.flatMap((m) => {
    const l = load(files[m.path]!, modelKind);
    return l.ok ? [[m.id, l.doc] as const] : [];
  }));
  registry = createRegistryView(reg.doc, models);
  exampleText = files[reg.doc.models.find((m) => m.id === example)!.path]!;
}

// The empty model `STC: New Model` writes (packages/vscode/src/extension.ts newModel).
const name = new URLSearchParams(location.search).get('name') ?? 'Lending Starter';
const empty: ModelDoc = {
  $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
  formatVersion: '1.12',
  model: { id: slugify(name), name },
  settings: {},
  imports: [],
  vvls: [],
  objects: [],
  relationships: [],
  physical: [],
  diagrams: [],
};
const created = applyText('model', JSON.stringify(empty), []);
if (!created.ok) throw new Error(created.errors[0]!.message);

// The TextDocument: text, a version bumped on every edit, and an undo stack standing in for VS Code's Ctrl+Z.
let text = exampleText ?? created.text;
let version = 1;
const history: string[] = [];
const listeners = new Set<(m: HostToCanvas) => void>();
// Every message both ways, for the walkthrough script to inspect.
const log: { dir: 'in' | 'out'; message: CanvasToHost | HostToCanvas }[] = [];
const toCanvas = (message: HostToCanvas) => {
  log.push({ dir: 'in', message });
  for (const l of listeners) l(message);
};
const session = new Session(
  {
    get version() {
      return version;
    },
    getText: () => text,
    edit: async (start, end, insert) => {
      history.push(text);
      text = text.slice(0, start) + insert + text.slice(end);
      version++;
      return true;
    },
  },
  toCanvas,
  async () => registry,
);
const host = {
  post: (message: CanvasToHost) => {
    log.push({ dir: 'out', message });
    void session.receive(message);
  },
};
const subscribe = (listener: (m: HostToCanvas) => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

// Ctrl+Z outside a text field undoes the last edit, as VS Code does for a custom text editor.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || (e.target as HTMLElement).closest('input, textarea, select')) return;
  const prev = history.pop();
  if (prev === undefined) return;
  e.preventDefault();
  text = prev;
  version++;
  void session.postState();
});

Object.assign(window, { stcLive: { text: () => text, log } });

createRoot(document.getElementById('root')!).render(
  <div className="stc-harness">
    <App host={host} subscribe={subscribe} openGuide={(topic) => host.post({ type: 'openGuide', topic })} />
  </div>,
);
