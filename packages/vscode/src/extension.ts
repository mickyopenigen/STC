// VS Code wiring: the custom text editor for *.model.json, Problems diagnostics and the STC commands.
// All model logic is core's; this file only moves text between VS Code and core (never shells out to `stc`).
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import * as vscode from 'vscode';
import {
  applyText,
  attachRanges,
  parseJson,
  physicalizeText,
  pointerSpan,
  slugify,
  validateText,
  type Diagnostic,
} from '@stc/core';
import type { SourceLocation } from '@stc/core/query';
import type { CanvasToHost, HostToCanvas } from '@stc/canvas';
import type { ModelDoc } from '@stc/schema';
import { workspaceRegistry, type ReadText } from './registry.js';
import { minimalEdit, Session } from './session.js';

const VIEW_TYPE = 'stc.modelEditor';
/** Re-parse delay after a text change; well inside the 500 ms sync budget. */
const DEBOUNCE_MS = 100;

let problems: vscode.DiagnosticCollection;

/**
 * Returned by `activate` only when STC_EXTENSION_TEST=1 (the @vscode/test-electron suite in integration/): it sees
 * what the host posts to each canvas and can post as a canvas would, since tests cannot reach into the webview.
 */
export interface TestApi {
  onPost(listener: (uri: string, message: HostToCanvas) => void): vscode.Disposable;
  send(uri: string, message: CanvasToHost): Promise<void>;
}
const testPosts = new Set<(uri: string, message: HostToCanvas) => void>();
/** The open canvas sessions by document URI. */
const sessions = new Map<string, Session>();

/** Open (possibly dirty) documents win over the file on disk (ARCHITECTURE §8). */
const readText: ReadText = async (path) => {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && d.uri.fsPath === path);
  if (open) return open.getText();
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
};

// shortcut: re-reads the registry's models on every call; cache by document version if big registries get slow.
const registryFor = (uri: vscode.Uri) => (uri.scheme === 'file' ? workspaceRegistry(dirname(uri.fsPath), readText) : Promise.resolve(undefined));

function toVscode(d: Diagnostic): vscode.Diagnostic {
  const r = d.range;
  const range = r ? new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character) : new vscode.Range(0, 0, 0, 0);
  const severity =
    d.severity === 'error' ? vscode.DiagnosticSeverity.Error : d.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
  const out = new vscode.Diagnostic(range, d.message, severity);
  out.code = d.code;
  out.source = 'stc';
  return out;
}

/** One WorkspaceEdit (one undo step), then save so CLI and MCP writes rarely meet unsaved canvas edits (D52). */
async function replace(document: vscode.TextDocument, start: number, end: number, text: string): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), text);
  if (!(await vscode.workspace.applyEdit(edit))) return false;
  await document.save();
  return true;
}

function html(webview: vscode.Webview, dist: vscode.Uri): string {
  const nonce = randomBytes(16).toString('base64');
  const src = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, f)).toString();
  const csp = `default-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><link rel="stylesheet" href="${src('webview.css')}"></head><body><div id="root"></div><script type="module" nonce="${nonce}" src="${src('webview.js')}"></script></body></html>`;
}

async function goToSource(from: vscode.TextDocument, location: SourceLocation): Promise<void> {
  const reg = await registryFor(from.uri);
  let path: string | undefined = from.uri.fsPath;
  if (location.file === 'registry') path = reg?.path;
  else {
    const entry = reg?.view.doc.models.find((m) => m.id === location.modelId);
    if (reg && entry) path = resolve(dirname(reg.path), entry.path);
  }
  if (!path) return;
  const target = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
  const text = target.getText();
  const parsed = parseJson(text, { pointerMap: true });
  const span = parsed.ok ? pointerSpan(text, parsed.pointers!, location.path) : undefined;
  const selection = span && new vscode.Range(target.positionAt(span.start), target.positionAt(span.end));
  await vscode.window.showTextDocument(target, { selection, viewColumn: vscode.ViewColumn.Beside });
}

function canvasProvider(context: vscode.ExtensionContext): vscode.CustomTextEditorProvider {
  return {
    resolveCustomTextEditor(document, panel) {
      const dist = vscode.Uri.joinPath(context.extensionUri, 'dist');
      panel.webview.options = { enableScripts: true, localResourceRoots: [dist] };
      panel.webview.html = html(panel.webview, dist);
      const session = new Session(
        { get version() { return document.version; }, getText: () => document.getText(), edit: (s, e, t) => replace(document, s, e, t) },
        (m) => {
          const text = document.getText();
          testPosts.forEach((l) => l(document.uri.toString(), m));
          // Ranges for the Problems panel only after the canvas has its state (sync budget).
          void panel.webview.postMessage(m).then(() => {
            if (m.type === 'state' && document.version === m.version) problems.set(document.uri, attachRanges(text, m.diagnostics).map(toVscode));
          });
        },
        async () => (await registryFor(document.uri))?.view,
      );
      sessions.set(document.uri.toString(), session);
      let timer: NodeJS.Timeout | undefined;
      const subs = [
        // Typing, undo/redo, git checkout and CLI writes all arrive here.
        vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document.uri.toString() !== document.uri.toString()) return;
          clearTimeout(timer);
          timer = setTimeout(() => void session.refresh(), DEBOUNCE_MS);
        }),
        panel.webview.onDidReceiveMessage((m: CanvasToHost) => (m.type === 'goToSource' ? goToSource(document, m.location) : session.receive(m))),
      ];
      panel.onDidDispose(() => {
        clearTimeout(timer);
        sessions.delete(document.uri.toString());
        subs.forEach((s) => s.dispose());
        problems.delete(document.uri);
      });
    },
  };
}

/** The *.model.json in the active tab, whether it shows the canvas or the text. */
function activeModelUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const uri = input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText ? input.uri : undefined;
  return uri?.path.endsWith('.model.json') ? uri : undefined;
}

async function withActiveModel(run: (doc: vscode.TextDocument) => Promise<unknown>): Promise<void> {
  const uri = activeModelUri();
  if (!uri) return void vscode.window.showWarningMessage('Open a *.model.json file first.');
  await run(await vscode.workspace.openTextDocument(uri));
}

async function validate(doc: vscode.TextDocument): Promise<void> {
  const text = doc.getText();
  const found = attachRanges(text, validateText('model', text, { gate: 'validate', registry: (await registryFor(doc.uri))?.view }));
  problems.set(doc.uri, found.map(toVscode));
  const errors = found.filter((d) => d.severity === 'error').length;
  void vscode.window.showInformationMessage(errors ? `${errors} error(s); see the Problems panel.` : 'The model is valid.');
}

async function physicalize(doc: vscode.TextDocument): Promise<void> {
  const text = doc.getText();
  const r = physicalizeText(text, { registry: (await registryFor(doc.uri))?.view });
  if (!r.ok) {
    problems.set(doc.uri, attachRanges(text, r.errors).map(toVscode));
    return void vscode.window.showErrorMessage(`Physicalize refused: ${r.errors[0]!.message}`);
  }
  if (!r.changed) return void vscode.window.showInformationMessage('The physical layer is up to date.');
  const e = minimalEdit(text, r.text);
  await replace(doc, e.start, e.end, e.text);
}

async function newModel(): Promise<void> {
  const folder = activeModelUri() ? vscode.Uri.joinPath(activeModelUri()!, '..') : vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!folder) return void vscode.window.showWarningMessage('Open a folder first.');
  const name = await vscode.window.showInputBox({ prompt: 'Model name', validateInput: (v) => (slugify(v) ? undefined : 'Enter a name.') });
  if (!name) return;
  const id = slugify(name);
  const uri = vscode.Uri.joinPath(folder, `${id}.model.json`);
  const exists = await vscode.workspace.fs.stat(uri).then(() => true, () => false);
  if (exists) return void vscode.window.showErrorMessage(`${id}.model.json already exists.`);
  const doc: ModelDoc = {
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.6',
    model: { id, name },
    settings: {},
    imports: [],
    vvls: [],
    objects: [],
    relationships: [],
    physical: [],
    diagrams: [],
  };
  // Same load -> validate -> serialize path as `stc init`.
  const r = applyText('model', JSON.stringify(doc), []);
  if (!r.ok) return void vscode.window.showErrorMessage(r.errors[0]!.message);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(r.text));
  await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
}

/** Opens the active model's canvas (or the registry's first model) in the landscape view. */
async function openRegistryLandscape(): Promise<void> {
  let uri = activeModelUri();
  if (!uri) {
    const path = (await vscode.workspace.findFiles('**/registry.json', '**/node_modules/**', 1))[0]?.fsPath;
    const reg = path ? await workspaceRegistry(dirname(path), readText) : undefined;
    const first = reg?.view.doc.models[0];
    if (reg && first) uri = vscode.Uri.file(resolve(dirname(reg.path), first.path));
  }
  if (!uri) return void vscode.window.showWarningMessage('Open a *.model.json file, or add a registry.json to this workspace.');
  await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
  sessions.get(uri.toString())?.showLandscape();
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  problems = vscode.languages.createDiagnosticCollection('stc');
  context.subscriptions.push(
    problems,
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, canvasProvider(context), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('stc.newModel', newModel),
    vscode.commands.registerCommand('stc.validate', () => withActiveModel(validate)),
    vscode.commands.registerCommand('stc.physicalize', () => withActiveModel(physicalize)),
    vscode.commands.registerCommand('stc.openRegistryLandscape', openRegistryLandscape),
    vscode.commands.registerCommand('stc.reopenAsText', () => vscode.commands.executeCommand('workbench.action.reopenTextEditor')),
  );
  if (process.env.STC_EXTENSION_TEST !== '1') return undefined;
  return {
    onPost: (listener) => (testPosts.add(listener), new vscode.Disposable(() => testPosts.delete(listener))),
    send: async (uri, message) => sessions.get(uri)?.receive(message),
  };
}

export function deactivate(): void {}
