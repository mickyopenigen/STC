// VS Code wiring: the custom text editor for *.model.json, Problems diagnostics and the STC commands.
// All model logic is core's; this file only moves text between VS Code and core (never shells out to `stc`).
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import {
  applyText,
  attachRanges,
  CODES,
  load,
  modelKind,
  parseJson,
  physicalizeText,
  pointerSpan,
  slugify,
  unpinNames,
  validateText,
  type Diagnostic,
  type Fix,
} from '@stc/core';
import type { SourceLocation } from '@stc/core/query';
import type { CanvasToHost, HostToCanvas } from '@stc/canvas';
import { guidePage, isGuideTopic } from '@stc/canvas/guide';
import type { ModelDoc } from '@stc/schema';
import { compileDdl, ddlSettingOp, importDdl, readDdlSettings } from './ddl.js';
import { workspaceRegistry, type ReadText } from './registry.js';
import { batchEdit, errorText, minimalEdit, Session, withHints } from './session.js';

const VIEW_TYPE = 'stc.modelEditor';
/** Re-parse delay after a text change; well inside the 500 ms sync budget. */
const DEBOUNCE_MS = 100;
/** Quiet time after another model or the registry changes before an open canvas re-reads the registry. */
const OTHERS_DEBOUNCE_MS = 500;

let problems: vscode.DiagnosticCollection;
let output: vscode.OutputChannel;
/** Remembers the folder each model's SQL was last written to. */
let memory: vscode.Memento;
const sqlFolderKey = (model: vscode.Uri): string => `sqlFolder:${model.toString()}`;
/** What Problems shows per document URI, with the core diagnostic behind each entry (for quick fixes and hovers). */
const reported = new Map<string, [vscode.Diagnostic, Diagnostic][]>();

/**
 * Returned by `activate` only when STC_EXTENSION_TEST=1 (the @vscode/test-electron suite in integration/): it sees
 * what the host posts to each canvas and can post as a canvas would, since tests cannot reach into the webview.
 */
export interface TestApi {
  /** Stands in for choosing a folder for a model's SQL in the dialog. */
  setSqlFolder(model: vscode.Uri, folder: vscode.Uri): Thenable<void>;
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
  // Message plus the hint inline, on one line like the CLI's `fix:` line.
  const out = new vscode.Diagnostic(range, d.hint ? `${d.message} Fix: ${d.hint}` : d.message, severity);
  // Clicking the code in Problems or a hover opens the bundled guide at it. Only a command can: a file link opens the page as text.
  out.code = { value: d.code, target: vscode.Uri.parse(`command:stc.openGuide?${encodeURIComponent(JSON.stringify([d.code]))}`) };
  out.source = 'stc';
  return out;
}

/** Puts core diagnostics (hints already filled) in the Problems panel with line ranges from the pointer map. */
function setProblems(uri: vscode.Uri, text: string, diags: Diagnostic[]): vscode.Diagnostic[] {
  const pairs = attachRanges(text, diags).map((d): [vscode.Diagnostic, Diagnostic] => [toVscode(d), d]);
  reported.set(uri.toString(), pairs);
  const out = pairs.map(([v]) => v);
  problems.set(uri, out);
  return out;
}

/** A Problems entry's code; ours also carry a link. */
const codeOf = (v: vscode.Diagnostic) => (typeof v.code === 'object' ? v.code.value : v.code);

/** The core diagnostic behind a Problems entry, matched by code, message and range (VS Code hands back copies). */
const coreDiagnostic = (uri: vscode.Uri, v: vscode.Diagnostic): Diagnostic | undefined =>
  reported.get(uri.toString())?.find(([r]) => codeOf(r) === codeOf(v) && r.message === v.message && r.range.isEqual(v.range))?.[1];

/**
 * Quick fixes: each diagnostic's machine-applicable `fixes`. Core attaches "Run stc physicalize" to drift only
 * when physicalize can run, so no generic Physicalize action is added here (#117).
 */
const quickFixes: vscode.CodeActionProvider = {
  provideCodeActions(document, _range, context) {
    const stc = context.diagnostics.filter((v) => v.source === 'stc');
    const actions = new Map<string, vscode.CodeAction>();
    for (const v of stc) {
      for (const fix of coreDiagnostic(document.uri, v)?.fixes ?? []) {
        const a = actions.get(fix.title) ?? new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
        a.diagnostics = [...(a.diagnostics ?? []), v];
        a.command = { command: 'stc.applyFix', title: fix.title, arguments: [document.uri, document.version, fix] };
        actions.set(fix.title, a);
      }
    }
    const pinned = stc.filter((v) => codeOf(v) === 'NAMING_STYLE' && coreDiagnostic(document.uri, v)?.path.includes('/physicalization/'));
    if (pinned.length) {
      const a = new vscode.CodeAction('Follow the logical names in the whole model', vscode.CodeActionKind.QuickFix);
      a.diagnostics = pinned;
      a.command = { command: 'stc.unpinNames', title: a.title, arguments: [document.uri] };
      actions.set(a.title, a);
    }
    return [...actions.values()];
  },
};

/** Hovering a diagnostic's range shows its code's `explain` text from core. */
const explainHover: vscode.HoverProvider = {
  provideHover(document, position) {
    const codes = [...new Set((reported.get(document.uri.toString()) ?? []).filter(([v]) => v.range.contains(position)).map(([, d]) => d.code))];
    if (!codes.length) return undefined;
    return new vscode.Hover(codes.map((c) => new vscode.MarkdownString(`**${c}**: ${CODES[c].explain}`)));
  },
};

/** Applies one quick fix as one WorkspaceEdit (one undo step), unless the document moved on since it was offered. */
async function applyFix(uri: vscode.Uri, version: number, fix: Fix): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const registry = (await registryFor(uri))?.view;
  if (doc.version !== version) return void vscode.window.showWarningMessage('The model changed since this fix was offered; try again.');
  const text = doc.getText();
  const r = batchEdit(text, fix.ops, registry, fix.physicalize);
  if (!r.ok) return void vscode.window.showErrorMessage(`The fix was not applied: ${errorText(text, r.errors)}`);
  if (r.edit) await replace(doc, r.edit.start, r.edit.end, r.edit.text);
  await refreshProblems(doc);
}

/** Without an open canvas nothing re-validates on change, so an edit made from Problems refreshes it here. */
async function refreshProblems(doc: vscode.TextDocument): Promise<void> {
  if (!sessions.has(doc.uri.toString())) await diagnose(doc);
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

/**
 * Opens the bundled user guide (dist/guide) in the Markdown preview: its front page, or the page and heading of a topic.
 * The canvas, Problems and any other caller name a topic, never a path, and an unknown one is refused.
 */
async function openGuide(guide: vscode.Uri, topic?: unknown): Promise<void> {
  if (topic !== undefined && !isGuideTopic(topic, CODES)) return void vscode.window.showErrorMessage('The user guide has no page for this.');
  const [page, fragment = ''] = (topic === undefined ? 'README.md' : guidePage(topic)).split('#');
  await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.joinPath(guide, page!).with({ fragment }));
}

/** One message from a canvas: edits go to its session, the rest only opens something. */
function receive(document: vscode.TextDocument, session: Session, m: CanvasToHost): unknown {
  if (m.type === 'goToSource') return goToSource(document, m.location);
  // `?? null`: a message without a topic is refused, not taken as "open the front page".
  if (m.type === 'openGuide') return vscode.commands.executeCommand('stc.openGuide', m.topic ?? null);
  // An edit made just before the click must be in the SQL.
  if (m.type === 'generateSql') return session.idle().then(() => (m.ids.length ? showSelectionSql(document, m.ids) : compileDdlCommand(document.uri, true)));
  return session.receive(m);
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
            if (m.type === 'state' && document.version === m.version) setProblems(document.uri, text, m.diagnostics);
          });
        },
        async () => (await registryFor(document.uri))?.view,
      );
      sessions.set(document.uri.toString(), session);
      let timer: NodeJS.Timeout | undefined;
      let othersTimer: NodeJS.Timeout | undefined;
      let othersChanged = false;
      // A hidden canvas waits until it is shown, so typing in one model does not make every open canvas re-read the registry.
      const checkUses = () => {
        clearTimeout(othersTimer);
        if (!panel.visible || !othersChanged) return;
        othersTimer = setTimeout(() => ((othersChanged = false), void session.refreshUses()), OTHERS_DEBOUNCE_MS);
      };
      const onOther = (uri: vscode.Uri) => {
        if (uri.toString() === document.uri.toString() || !/(\.model|\/registry)\.json$/.test(uri.path)) return;
        othersChanged = true;
        checkUses();
      };
      // Files changed on disk (CLI, git, a saved canvas edit); unsaved text arrives through onDidChangeTextDocument.
      const files = vscode.workspace.createFileSystemWatcher('**/{*.model,registry}.json');
      const subs = [
        files,
        files.onDidChange(onOther),
        files.onDidCreate(onOther),
        files.onDidDelete(onOther),
        panel.onDidChangeViewState(checkUses),
        // Typing, undo/redo, git checkout and CLI writes all arrive here.
        vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document.uri.toString() !== document.uri.toString()) return onOther(e.document.uri);
          clearTimeout(timer);
          timer = setTimeout(() => void session.refresh(), DEBOUNCE_MS);
        }),
        panel.webview.onDidReceiveMessage((m: CanvasToHost) => receive(document, session, m)),
      ];
      panel.onDidDispose(() => {
        clearTimeout(timer);
        clearTimeout(othersTimer);
        sessions.delete(document.uri.toString());
        subs.forEach((s) => s.dispose());
        problems.delete(document.uri);
        reported.delete(document.uri.toString());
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

async function diagnose(doc: vscode.TextDocument): Promise<vscode.Diagnostic[]> {
  const registry = (await registryFor(doc.uri))?.view;
  const text = doc.getText();
  return setProblems(doc.uri, text, withHints(validateText('model', text, { gate: 'validate', registry })));
}

async function validate(doc: vscode.TextDocument): Promise<void> {
  const found = await diagnose(doc);
  const errors = found.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length;
  void vscode.window.showInformationMessage(errors ? `${errors} error(s); see the Problems panel.` : 'The model is valid.');
}

async function physicalize(doc: vscode.TextDocument): Promise<void> {
  const registry = (await registryFor(doc.uri))?.view;
  const text = doc.getText();
  const r = physicalizeText(text, { registry });
  if (!r.ok) {
    setProblems(doc.uri, text, withHints(r.errors));
    return void vscode.window.showErrorMessage(`Physicalize refused: ${errorText(text, r.errors)}`);
  }
  if (!r.changed) return void vscode.window.showInformationMessage('The physical layer is up to date.');
  const e = minimalEdit(text, r.text);
  await replace(doc, e.start, e.end, e.text);
  await refreshProblems(doc);
}

/** Drops every pinned table and column name, so names come from the logical model again: one edit, one undo step (#212). */
async function followLogicalNames(doc: vscode.TextDocument): Promise<void> {
  const registry = (await registryFor(doc.uri))?.view;
  const text = doc.getText();
  const loaded = load(text, modelKind);
  if (!loaded.ok) {
    setProblems(doc.uri, text, withHints(loaded.errors));
    return void vscode.window.showErrorMessage(`Fix the model first: ${loaded.errors[0]!.message}`);
  }
  const { ops, unpinned, kept } = unpinNames(loaded.doc, undefined, { registry });
  if (!unpinned.length && !kept.length) return void vscode.window.showInformationMessage('No table or column name is pinned; they all follow the logical names.');
  if (unpinned.length) {
    const r = batchEdit(text, ops, registry, 'required');
    if (!r.ok) return void vscode.window.showErrorMessage(`Names were not changed: ${errorText(text, r.errors)}`);
    if (r.edit) await replace(doc, r.edit.start, r.edit.end, r.edit.text);
    await refreshProblems(doc);
  }
  const done = `${unpinned.length} pinned name(s) now follow the logical names.`;
  if (!kept.length) return void vscode.window.showInformationMessage(`${done} Tables that are already deployed need an alter script. Undo reverts this.`);
  output.appendLine(`Pinned names kept in ${vscode.workspace.asRelativePath(doc.uri)}:`);
  for (const { pin, errors } of kept) output.appendLine(`  ${pin.name}: ${errorText(text, errors)}`);
  const why = `${kept.length} stayed pinned, because the generated name is already used or not allowed: ${kept.slice(0, 5).map((k) => k.pin.name).join(', ')}${kept.length > 5 ? ', …' : ''}.`;
  if (await vscode.window.showWarningMessage(`${done} ${why}`, 'Show details')) output.show();
}

/**
 * Asks where to save a new model; the name always ends in one `.model.json`. The filter is plain `json` because VS Code's
 * own (simple) dialog compares only the last extension, and so added `.model.json` to `lnd.model.json` again (#311).
 */
async function askModelUri(defaultUri: vscode.Uri): Promise<vscode.Uri | undefined> {
  const uri = await vscode.window.showSaveDialog({ title: 'Save the new model as', defaultUri, filters: { 'STC model': ['json'] } });
  return uri?.with({ path: `${uri.path.replace(/(\.model)?(\.json)?$/i, '')}.model.json` });
}

/**
 * The Explorer right-click passes the folder; otherwise the model goes next to the active model, else in the first
 * workspace folder, else (no folder open) wherever the user saves it. A string `name` skips the prompt (tests).
 */
async function newModel(target?: unknown, name?: unknown): Promise<void> {
  const folder =
    target instanceof vscode.Uri ? target : activeModelUri() ? vscode.Uri.joinPath(activeModelUri()!, '..') : vscode.workspace.workspaceFolders?.[0]?.uri;
  if (typeof name !== 'string') name = await vscode.window.showInputBox({ prompt: 'Model name', value: folder && basename(folder.path), validateInput: (v) => (slugify(v) ? undefined : 'Enter a name.') });
  if (typeof name !== 'string' || !slugify(name)) return;
  const id = slugify(name);
  const uri = folder
    ? vscode.Uri.joinPath(folder, `${id}.model.json`)
    : await askModelUri(vscode.Uri.file(join(homedir(), `${id}.model.json`)));
  if (!uri) return;
  const exists = await vscode.workspace.fs.stat(uri).then(() => true, () => false);
  if (exists) return void vscode.window.showErrorMessage(`${vscode.workspace.asRelativePath(uri)} already exists.`);
  const doc: ModelDoc = {
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.13',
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

/** Asks for a .sql file (unless right-clicked), then where to save the new model; opens it on the canvas. */
async function importDdlCommand(sqlUri?: vscode.Uri): Promise<void> {
  sqlUri ??= (await vscode.window.showOpenDialog({ title: 'Choose a Databricks DDL file to import', filters: { 'SQL files': ['sql'] } }))?.[0];
  if (!sqlUri) return;
  const r = importDdl(new TextDecoder().decode(await vscode.workspace.fs.readFile(sqlUri)));
  if (!r.ok) return void vscode.window.showErrorMessage(`Could not import this file: ${r.errors[0]!.message}`);
  const uri = await askModelUri(vscode.Uri.joinPath(sqlUri, '..', `${r.modelId}.model.json`));
  if (!uri) return;
  // Create only (like `stc import ddl` without --into): never replace an existing model.
  if (await vscode.workspace.fs.stat(uri).then(() => true, () => false))
    return void vscode.window.showErrorMessage(`${vscode.workspace.asRelativePath(uri)} already exists. Choose a new file name.`);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(r.text));
  await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
  sessions.get(uri.toString())?.show('names');
  if (!r.report.length) return;
  output.appendLine(`Import of ${vscode.workspace.asRelativePath(sqlUri)} into ${vscode.workspace.asRelativePath(uri)}:`);
  for (const line of r.report) output.appendLine(line);
  if (await vscode.window.showWarningMessage(`The model differs from the DDL: ${r.report[0]}`, 'Show details')) output.show();
}

/**
 * Copies the bundled example into a folder the user picks, so the installed files stay as they are, and opens it.
 * A Uri `parent` skips the folder dialog (tests).
 */
async function openSample(sample: vscode.Uri, parent?: unknown): Promise<void> {
  if (!(parent instanceof vscode.Uri))
    parent = (
      await vscode.window.showOpenDialog({
        title: 'Choose a folder for your copy of the sample',
        openLabel: 'Copy sample here',
        defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(homedir()),
        canSelectFiles: false,
        canSelectFolders: true,
      })
    )?.[0];
  if (!(parent instanceof vscode.Uri)) return;
  const target = vscode.Uri.joinPath(parent, 'stc-sample');
  // Never replace a copy the user may have edited.
  if (await vscode.workspace.fs.stat(target).then(() => true, () => false))
    return void vscode.window.showErrorMessage('This folder already has an stc-sample folder. Open the models in it, or choose another folder.');
  await vscode.workspace.fs.copy(sample, target, { overwrite: false });
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.joinPath(target, 'product/product.model.json'), VIEW_TYPE);
}

/** Shows the catalog, schema and CHECK settings; changing one saves it in the model. True when the user goes on to compile. */
async function chooseDdlSettings(doc: vscode.TextDocument): Promise<boolean> {
  for (;;) {
    const now = readDdlSettings(doc.getText());
    if (!now) return true; // compiling reports why the model does not load
    const items = [
      { label: '$(play) Compile to a folder…' },
      { key: 'catalog', label: `Catalog: ${now.catalog}`, description: 'Change' },
      { key: 'schema', label: `Schema: ${now.schema}`, description: 'Change' },
      { key: 'checks', label: `CHECK constraints: ${now.checks ? 'on' : 'off'}`, description: `Turn ${now.checks ? 'off' : 'on'}`, detail: 'Databricks rejects rows outside a code list, minimum or maximum' },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Compile Databricks DDL', placeHolder: 'Compile, or change a setting. Settings are saved in the model.' });
    if (!pick) return false;
    if (!pick.key) return true;
    let op;
    if (pick.key === 'checks') op = ddlSettingOp(doc.getText(), { checks: !now.checks });
    else {
      const key = pick.key as 'catalog' | 'schema';
      const name = await vscode.window.showInputBox({
        title: key === 'catalog' ? 'Catalog for the tables' : 'Schema for the tables',
        prompt: `Leave empty for the default (${key === 'catalog' ? 'main' : "the model's ID"}).`,
        value: now[key],
        validateInput: (v) => (/[\s./]/.test(v.trim()) ? 'Use a name without spaces, periods or slashes.' : undefined),
      });
      if (name === undefined || name.trim() === now[key]) continue;
      op = ddlSettingOp(doc.getText(), { [key]: name.trim() || undefined });
    }
    const r = batchEdit(doc.getText(), [op], (await registryFor(doc.uri))?.view);
    if (!r.ok) {
      setProblems(doc.uri, doc.getText(), withHints(r.errors));
      void vscode.window.showErrorMessage(`Could not save the setting: ${errorText(doc.getText(), r.errors)}`);
      return false;
    }
    if (r.edit) await replace(doc, r.edit.start, r.edit.end, r.edit.text);
    await refreshProblems(doc);
  }
}

/** The model's SQL files, for all of it or for the `selected` IDs; undefined, with the reason shown, when the model has errors. */
async function compileOrExplain(doc: vscode.TextDocument, selected?: readonly string[]) {
  const text = doc.getText();
  const r = compileDdl(text, (await registryFor(doc.uri))?.view, selected);
  if (r.ok) return r.artifacts;
  setProblems(doc.uri, text, withHints(r.errors));
  void vscode.window.showErrorMessage(`Fix the model first: ${errorText(text, r.errors)} (see the Problems panel).`);
  return undefined;
}

/** Opens the SQL for the selected objects or tables in a new unsaved tab, so it never replaces deploy.sql. */
async function showSelectionSql(doc: vscode.TextDocument, ids: readonly string[]): Promise<void> {
  const artifacts = await compileOrExplain(doc, ids);
  if (!artifacts) return;
  if (!artifacts[0]) return void vscode.window.showWarningMessage('What you selected has no table in this model, so there is no SQL for it.');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'sql', content: artifacts[0].content }));
}

/**
 * Writes the model's Databricks DDL (deploy.sql and tables/*.sql) into a chosen folder and opens deploy.sql. With
 * `again` (the canvas button) it asks nothing while the folder it last wrote this model's SQL to still exists.
 */
async function compileDdlCommand(modelUri?: vscode.Uri, again = false): Promise<void> {
  modelUri ??= activeModelUri();
  if (!modelUri) return void vscode.window.showWarningMessage('Open a *.model.json file first.');
  const doc = await vscode.workspace.openTextDocument(modelUri);
  const saved = memory.get<string>(sqlFolderKey(modelUri));
  const folder = saved === undefined ? undefined : vscode.Uri.parse(saved);
  const last = folder && (await vscode.workspace.fs.stat(folder).then(() => folder, () => undefined));
  let out = again ? last : undefined;
  if (!out && !(await chooseDdlSettings(doc))) return;
  const artifacts = await compileOrExplain(doc);
  if (!artifacts) return;
  out ??= (
    await vscode.window.showOpenDialog({
      title: 'Choose a folder for the SQL files',
      openLabel: 'Save SQL here',
      defaultUri: last ?? vscode.Uri.joinPath(modelUri, '..'),
      canSelectFiles: false,
      canSelectFolders: true,
    })
  )?.[0];
  if (!out) return;
  await memory.update(sqlFolderKey(modelUri), out.toString());
  for (const a of artifacts) await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(out, a.path), new TextEncoder().encode(a.content));
  await vscode.window.showTextDocument(vscode.Uri.joinPath(out, 'deploy.sql'));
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
  sessions.get(uri.toString())?.show('landscape');
}

/** The `$schema` URLs STC writes into files (D53 placeholder host). */
const SCHEMA_URLS = ['model', 'registry', 'dq'].map((k) => `https://schemas.stc.invalid/${k}.schema.v1.json`);

/**
 * The JSON text editor loads a file's own `$schema` URL ahead of any jsonValidation match, and the placeholder host
 * never resolves ("Unable to load schema"). Only the `json.schemas` setting can key a schema by URL, so each STC URL
 * is added to the user's settings as a `$ref` to the bundled file. The user's own entries are left alone; ours are
 * rewritten when the path changes (each extension version has its own folder).
 *
 * It must be a `file:` URI, which JSON support reads itself. Any other scheme is opened as a document, which VS Code
 * closes after 3 minutes; JSON support then drops our entry, fetches the placeholder host and warns after all (#208).
 * shortcut: edits user settings; drop this once the schemas have a real host (#189).
 */
async function registerSchemaUrls(extensionUri: vscode.Uri): Promise<void> {
  const json = vscode.workspace.getConfiguration('json');
  const current = json.inspect<{ url?: string; schema?: { $ref?: string } }[]>('schemas')?.globalValue ?? [];
  const ours = SCHEMA_URLS.map((url) => ({ url, schema: { $ref: vscode.Uri.joinPath(extensionUri, 'dist/schemas', basename(url)).toString() } }));
  // Written by another version of the extension: `stc-schema:` before #208, another folder's dist/schemas since.
  const stale = (s: (typeof current)[number]) =>
    ours.some((o) => o.url === s.url && o.schema.$ref !== s.schema?.$ref && /^stc-schema:|^file:.*\/dist\/schemas\/[^/]+$/.test(s.schema?.$ref ?? ''));
  const kept = current.filter((s) => !stale(s));
  const missing = ours.filter((o) => !kept.some((s) => s.url === o.url));
  if (missing.length) await json.update('schemas', [...kept, ...missing], vscode.ConfigurationTarget.Global);
}

/** Shows the STC view with its New Model button (package.json `stc.start`) while the open folder has nothing in it but dotfiles (#313). */
async function noteEmptyFolder(): Promise<boolean> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const names = await Promise.all(folders.map((f) => vscode.workspace.fs.readDirectory(f.uri).then((all) => all.map(([name]) => name), () => ['unreadable'])));
  const empty = folders.length > 0 && names.flat().every((n) => n.startsWith('.'));
  await vscode.commands.executeCommand('setContext', 'stc.emptyFolder', empty);
  return empty;
}

/** The extension starts with every window, to see an empty folder. Settings are only written once a model is there to need them. */
async function schemasOnceUsed(context: vscode.ExtensionContext): Promise<void> {
  const isOurs = (d: vscode.TextDocument) => /(\.(model|dq)|[/\\]registry)\.json$/.test(d.uri.path);
  let done = false;
  const register = () => {
    if (done) return;
    done = true;
    registerSchemaUrls(context.extensionUri).catch((e: unknown) => output.appendLine(`Could not register the STC JSON schemas in settings: ${String(e)}`));
  };
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => isOurs(d) && register()));
  if (vscode.workspace.textDocuments.some(isOurs) || (await vscode.workspace.findFiles('**/*.model.json', undefined, 1)).length) register();
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  problems = vscode.languages.createDiagnosticCollection('stc');
  output = vscode.window.createOutputChannel('STC');
  memory = context.workspaceState;
  context.subscriptions.push(
    problems,
    output,
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, canvasProvider(context), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('stc.newModel', newModel),
    vscode.commands.registerCommand('stc.validate', () => withActiveModel(validate)),
    // Quick fixes pass the document; the palette acts on the active model.
    vscode.commands.registerCommand('stc.physicalize', (uri?: vscode.Uri) => (uri ? vscode.workspace.openTextDocument(uri).then(physicalize) : withActiveModel(physicalize))),
    vscode.commands.registerCommand('stc.unpinNames', (uri?: vscode.Uri) => (uri ? vscode.workspace.openTextDocument(uri).then(followLogicalNames) : withActiveModel(followLogicalNames))),
    vscode.commands.registerCommand('stc.applyFix', applyFix),
    vscode.languages.registerCodeActionsProvider({ pattern: '**/*.model.json' }, quickFixes, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerHoverProvider({ pattern: '**/*.model.json' }, explainHover),
    vscode.commands.registerCommand('stc.openRegistryLandscape', openRegistryLandscape),
    vscode.commands.registerCommand('stc.importDdl', importDdlCommand),
    vscode.commands.registerCommand('stc.openSample', (parent?: unknown) => openSample(vscode.Uri.joinPath(context.extensionUri, 'dist/sample'), parent)),
    vscode.commands.registerCommand('stc.openGuide', (topic?: unknown) => openGuide(vscode.Uri.joinPath(context.extensionUri, 'dist/guide'), topic)),
    vscode.commands.registerCommand('stc.compileDdl', (uri?: vscode.Uri) => compileDdlCommand(uri)),
    vscode.commands.registerCommand('stc.reopenAsText', () => vscode.commands.executeCommand('workbench.action.reopenTextEditor')),
    // No rows: its buttons are the viewsWelcome text.
    vscode.window.registerTreeDataProvider('stc.start', { getChildren: () => [], getTreeItem: (x: vscode.TreeItem) => x }),
    vscode.workspace.onDidChangeWorkspaceFolders(noteEmptyFolder),
    ...(vscode.workspace.workspaceFolders ?? []).flatMap((f) => {
      const top = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(f, '*'), false, true, false);
      return [top, top.onDidCreate(noteEmptyFolder), top.onDidDelete(noteEmptyFolder)];
    }),
  );
  void schemasOnceUsed(context);
  // VS Code starts an extension's Explorer section folded up, which would hide the button: open it, leaving the focus alone.
  void noteEmptyFolder().then((empty) => empty && vscode.commands.executeCommand('stc.start.focus', { preserveFocus: true }));
  if (process.env.STC_EXTENSION_TEST !== '1') return undefined;
  return {
    setSqlFolder: (model, folder) => memory.update(sqlFolderKey(model), folder.toString()),
    onPost: (listener) => (testPosts.add(listener), new vscode.Disposable(() => testPosts.delete(listener))),
    send: async (uri, message) => {
      const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
      if (document && sessions.has(uri)) await receive(document, sessions.get(uri)!, message);
    },
  };
}

export function deactivate(): void {}
