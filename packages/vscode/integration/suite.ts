// P1 integration tests in a real VS Code (@vscode/test-electron), launched by integration/run.ts on a git-backed temp
// copy of examples/retail-lending. Bundled to dist-integration/suite.cjs. The webview is out of a test's reach, so
// the extension's test API (STC_EXTENSION_TEST=1) shows what the host posts to it and posts as the canvas would.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import * as vscode from 'vscode';
import { applyModelText, modelKind, serialize } from '@stc/core';
import type { StateMessage } from '@stc/canvas';
import type { ModelDoc } from '@stc/schema';
import type { TestApi } from '../src/extension.js';
import { workspaceRegistry } from '../src/registry.js';

const CI_SLACK = process.env.CI ? 2 : 1;
let api: TestApi;
const root = () => vscode.workspace.workspaceFolders![0]!.uri;
const customer = () => vscode.Uri.joinPath(root(), 'customer/customer.model.json');
const extension = () => {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === '@stc/vscode');
  assert.ok(ext, 'the STC extension is loaded');
  return ext;
};
/** A Problems entry's code; ours carry a link too. */
const codeOf = (d: vscode.Diagnostic) => (typeof d.code === 'object' ? d.code.value : d.code);
const git = (...args: string[]) => execFileSync('git', args, { cwd: root().fsPath, stdio: 'pipe' });

/** Resolves with the first state posted for `uri` that satisfies `pred`, after `trigger` runs. */
async function stateAfter(uri: vscode.Uri, pred: (s: StateMessage) => boolean, trigger: () => unknown, timeout = 10_000): Promise<StateMessage> {
  let off: vscode.Disposable | undefined;
  let timer: NodeJS.Timeout | undefined;
  const found = new Promise<StateMessage>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no matching state for ${uri.path} within ${timeout} ms`)), timeout);
    off = api.onPost((u, m) => {
      if (u === uri.toString() && m.type === 'state' && pred(m)) resolve(m);
    });
  });
  try {
    await trigger();
    return await found;
  } finally {
    off?.dispose();
    clearTimeout(timer);
  }
}

async function until(check: () => boolean, what: string, timeout = 5000, poll?: () => Promise<void>): Promise<void> {
  const end = performance.now() + timeout;
  while ((await poll?.(), !check())) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const doc = () => vscode.workspace.textDocuments.find((d) => d.uri.toString() === customer().toString())!;
const names = (s: StateMessage) => s.doc?.objects.map((o) => o.name) ?? [];
let opened: StateMessage;

const tests: [string, () => Promise<void>][] = [
  [
    '#208: a new model and every example open with zero problems, and stay so once VS Code closes cached documents',
    async () => {
      const examples = await vscode.workspace.findFiles('**/*.model.json');
      const fresh = vscode.Uri.joinPath(root(), 'fresh.model.json');
      const found = () => [...examples, fresh].flatMap((u) => vscode.languages.getDiagnostics(u).map((d) => `${u.path}: ${d.message}`));
      const settled = () => new Promise((r) => setTimeout(r, 2000)); // JSON validation has no "done" event
      const addObject = (name: string) =>
        stateAfter(fresh, (s) => names(s).includes(name), () => {
          const baseVersion = vscode.workspace.textDocuments.find((d) => d.uri.toString() === fresh.toString())!.version;
          return api.send(fresh.toString(), { type: 'ops', baseVersion, ops: [{ op: 'addObject', name, layers: ['logical'], attributes: [{ name: 'Name', logicalType: 'string', fields: { keyRole: 'primary' } }] }] as never });
        });
      for (const uri of examples) await stateAfter(uri, (s) => s.doc !== null, () => vscode.commands.executeCommand('vscode.openWith', uri, 'stc.modelEditor'), 30_000);
      await stateAfter(fresh, (s) => s.doc !== null, () => vscode.commands.executeCommand('stc.newModel', root(), 'Fresh'), 30_000);
      await settled();
      // Any JSON setting change makes JSON support take the schema settings afresh, as in a user's first session.
      await vscode.workspace.getConfiguration('json').update('maxItemsComputed', 5001, vscode.ConfigurationTarget.Workspace);
      await addObject('Branch');
      await settled();
      assert.deepEqual(found(), []);

      // VS Code closes a document nobody shows after 3 minutes, or once some 60 newer ones exist (the quick way). When
      // the schema was such a document, JSON support then went back to the placeholder host and warned on every file.
      const filler = vscode.workspace.registerTextDocumentContentProvider('stc-filler', { provideTextDocumentContent: () => '' });
      for (let i = 0; i < 70; i++) await vscode.workspace.openTextDocument(vscode.Uri.parse(`stc-filler:/${i}.txt`));
      filler.dispose();
      await until(() => !vscode.workspace.textDocuments.some((d) => d.uri.path === '/0.txt'), 'VS Code to close cached documents');
      await addObject('Teller');
      await settled();
      assert.deepEqual(found(), []);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    },
  ],
  [
    'AC1: a model opens on the canvas (webview ready -> state) without errors',
    async () => {
      const t = performance.now();
      opened = await stateAfter(customer(), (s) => s.doc !== null, () => vscode.commands.executeCommand('vscode.openWith', customer(), 'stc.modelEditor'), 30_000);
      console.log(JSON.stringify({ metric: 'vscode.open', ms: Math.round(performance.now() - t) }));
      assert.deepEqual(opened.diagnostics.filter((d) => d.severity === 'error'), []);
      assert.deepEqual(names(opened), ['Address', 'Customer']);
    },
  ],
  [
    'AC2 + AC6: one op batch is one saved edit and one undo step; undo and redo are byte-identical',
    async () => {
      const before = doc().getText();
      const ops = [{ op: 'addObject', name: 'Branch', layers: ['logical'] }];
      const registry = await workspaceRegistry(dirname(customer().fsPath), (p) => readFile(p, 'utf8').catch(() => undefined));
      const expected = applyModelText(before, ops, { registry: registry?.view }); // the editor re-physicalizes (D63)
      assert.ok(expected.ok);
      const after = await stateAfter(customer(), (s) => names(s).includes('Branch'), () => api.send(customer().toString(), { type: 'ops', baseVersion: opened.version, ops: ops as never }));
      assert.equal(doc().getText(), expected.text);
      assert.equal(readFileSync(customer().fsPath, 'utf8'), expected.text, 'saved to disk (D52)');
      assert.equal(after.version, doc().version);

      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === before, 'undo to restore the text');
      await vscode.commands.executeCommand('redo');
      await until(() => doc().getText() === expected.text, 'redo to restore the edit');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === before, 'second undo');
      await doc().save();
    },
  ],
  [
    'AC3: an edit to the JSON text reaches the open canvas within 500 ms',
    async () => {
      const model = JSON.parse(doc().getText()) as ModelDoc;
      model.objects.find((o) => o.id === 'obj_address')!.name = 'Location';
      const text = serialize(model, modelKind);
      const t = performance.now();
      await stateAfter(customer(), (s) => names(s).includes('Location'), async () => {
        const e = new vscode.WorkspaceEdit();
        e.replace(customer(), new vscode.Range(doc().positionAt(0), doc().positionAt(doc().getText().length)), text);
        await vscode.workspace.applyEdit(e);
      });
      const ms = performance.now() - t;
      console.log(JSON.stringify({ metric: 'vscode.textEditToState', ms: Math.round(ms), budget: 500 }));
      assert.ok(ms < 500 * CI_SLACK, `${ms} ms`);
      await doc().save();
    },
  ],
  [
    'AC3: a git checkout of another branch reloads the canvas cleanly, and back again',
    async () => {
      // Drop the previous test's saved rename; the file changing on disk is itself a reload.
      await stateAfter(customer(), (s) => names(s).includes('Address'), () => git('checkout', '--', '.'));
      const other = await stateAfter(customer(), (s) => names(s).includes('Teller'), () => git('checkout', 'other'));
      assert.deepEqual(other.diagnostics.filter((d) => d.severity === 'error'), []);
      assert.equal(doc().isDirty, false);
      const back = await stateAfter(customer(), (s) => !names(s).includes('Teller'), () => git('checkout', 'main'));
      assert.deepEqual(names(back), ['Address', 'Customer']);
      assert.equal(doc().getText(), readFileSync(customer().fsPath, 'utf8'));
    },
  ],
  [
    '#235: a list another model uses reaches the canvas with its uses, and stays current when that model changes',
    async () => {
      const reference = vscode.Uri.joinPath(root(), 'reference/reference.model.json');
      const uses = (s: StateMessage) => (s.vvlUsesElsewhere ?? []).filter((u) => u.vvlId === 'vvl_country').map((u) => `${u.modelName} ${u.objectName} ${u.attributeName}`);
      const text = readFileSync(customer().fsPath, 'utf8');
      const first = await stateAfter(reference, (s) => s.doc !== null, () => vscode.commands.executeCommand('vscode.openWith', reference, 'stc.modelEditor'), 30_000);
      assert.deepEqual(uses(first), ['Customer Address Country']);
      const r = applyModelText(text, [{ op: 'updateAttribute', id: 'att_country', set: { name: 'Nation' } }], {});
      assert.ok(r.ok);
      // On disk, as the CLI or git would write it.
      await stateAfter(reference, (s) => uses(s)[0] === 'Customer Address Nation', () => writeFileSync(customer().fsPath, r.text));
      await stateAfter(reference, (s) => uses(s)[0] === 'Customer Address Country', () => writeFileSync(customer().fsPath, text));
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await until(() => !doc() || doc().getText() === text, 'the customer model to be back');
    },
  ],
  [
    'STC: Open Registry Landscape shows the active model\'s canvas in the landscape view',
    async () => {
      let shown = false;
      const off = api.onPost((u, m) => (shown ||= u === customer().toString() && m.type === 'show'));
      try {
        await vscode.commands.executeCommand('stc.openRegistryLandscape');
        await until(() => shown, 'a show message to the canvas');
      } finally {
        off.dispose();
      }
    },
  ],
  [
    'AC8: the Problems panel shows validator errors on the offending line',
    async () => {
      const text = doc().getText();
      const bad = text.replace('"vvlRef": "reference:vvl_country"', '"vvlRef": "vvl_missing"');
      assert.notEqual(bad, text);
      const e = new vscode.WorkspaceEdit();
      e.replace(customer(), new vscode.Range(doc().positionAt(0), doc().positionAt(text.length)), bad);
      await vscode.workspace.applyEdit(e);
      const line = bad.split('\n').findIndex((l) => l.includes('"vvl_missing"'));
      let found: vscode.Diagnostic | undefined;
      await until(() => !!(found = vscode.languages.getDiagnostics(customer()).find((d) => d.source === 'stc' && codeOf(d) === 'VVL_UNKNOWN')), 'VVL_UNKNOWN in Problems');
      assert.equal(found!.severity, vscode.DiagnosticSeverity.Error);
      assert.equal(found!.range.start.line, line, `VVL_UNKNOWN on line ${found!.range.start.line}, expected ${line}`);
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === text, 'undo of the bad edit');
      await until(() => !vscode.languages.getDiagnostics(customer()).some((d) => d.severity === vscode.DiagnosticSeverity.Error), 'errors to clear');
    },
  ],
  [
    '#89: Problems shows the hint, hovers explain, and a quick fix clears its diagnostic in one undo step',
    async () => {
      const text = doc().getText();
      const model = JSON.parse(text) as ModelDoc;
      model.objects[0]!.attributes[1]!.name = 'Renamed Thing';
      const drifted = serialize(model, modelKind);
      const e = new vscode.WorkspaceEdit();
      e.replace(customer(), new vscode.Range(doc().positionAt(0), doc().positionAt(text.length)), drifted);
      await vscode.workspace.applyEdit(e);
      let found: vscode.Diagnostic | undefined;
      await until(() => !!(found = vscode.languages.getDiagnostics(customer()).find((d) => codeOf(d) === 'PHYSICAL_DRIFT')), 'PHYSICAL_DRIFT in Problems');
      assert.match(found!.message, / Fix: Run stc physicalize/);
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', customer(), found!.range.start);
      assert.ok(hovers.some((h) => h.contents.some((c) => (c as vscode.MarkdownString).value?.startsWith('**PHYSICAL_DRIFT**: '))), 'explain hover');
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', customer(), found!.range);
      const fix = actions.find((a) => a.title === 'Run stc physicalize');
      assert.ok(fix?.command, `quick fix offered among ${actions.map((a) => a.title).join(', ')}`);
      await vscode.commands.executeCommand(fix.command.command, ...(fix.command.arguments ?? []));
      await until(() => !vscode.languages.getDiagnostics(customer()).some((d) => codeOf(d) === 'PHYSICAL_DRIFT'), 'the drift to clear');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === drifted, 'one undo to restore the drifted text');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === text, 'undo of the rename');
      await doc().save();
    },
  ],
  [
    '#212: a NAMING_STYLE quick fix follows the logical name, and one command unpins the whole model, one undo each',
    async () => {
      const text = doc().getText();
      const model = JSON.parse(text) as ModelDoc;
      const [first, second] = model.objects;
      for (const o of [first!, second!]) o.physicalization = { ...o.physicalization, pattern: '1:1', params: { ...o.physicalization?.params, tableName: `LEGACY_${o.id}` } };
      const pinned = serialize(model, modelKind);
      const e = new vscode.WorkspaceEdit();
      e.replace(customer(), new vscode.Range(doc().positionAt(0), doc().positionAt(text.length)), pinned);
      await vscode.workspace.applyEdit(e);
      const style = () => vscode.languages.getDiagnostics(customer()).filter((d) => codeOf(d) === 'NAMING_STYLE');
      await until(() => style().length === 2, 'two NAMING_STYLE warnings');
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', customer(), style()[0]!.range);
      const titles = actions.map((a) => a.title);
      assert.match(titles[0]!, /^Follow the logical name instead of "LEGACY_/);
      const all = actions.find((a) => a.title === 'Follow the logical names in the whole model');
      assert.ok(all?.command && actions[0]!.command, `offered: ${titles.join(', ')}`);
      const pins = () => (doc().getText().match(/"tableName": "LEGACY_/g) ?? []).length;
      await vscode.commands.executeCommand(actions[0]!.command.command, ...(actions[0]!.command.arguments ?? []));
      await until(() => style().length === 1 && pins() === 1, 'one name to follow');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === pinned, 'one undo of the quick fix');
      await vscode.commands.executeCommand(all.command.command, ...(all.command.arguments ?? []));
      await until(() => pins() === 0 && style().length === 0, 'every name to follow');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === pinned, 'one undo of the command');
      await vscode.commands.executeCommand('undo');
      await until(() => doc().getText() === text, 'undo of the pins');
      await doc().save();
    },
  ],
  [
    '#185: model and registry files opened as text get schema checks and completion, with no "Unable to load schema"',
    async () => {
      const cases = [
        { uri: customer(), from: '"formatVersion": "1.9"', after: '"settings": {', suggests: 'namingStandard' },
        { uri: vscode.Uri.joinPath(root(), 'registry.json'), from: '"formatVersion": "1.0"', after: '"models": [\n    {\n      "', suggests: 'ontology' },
      ];
      const label = (i: vscode.CompletionItem) => (typeof i.label === 'string' ? i.label : i.label.label);
      const json = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.source !== 'stc');
      for (const c of cases) {
        const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(c.uri));
        const text = editor.document.getText();
        // A property-name position: inside `settings: {}`, or the first key of the registry's first model.
        const at = editor.document.positionAt(text.indexOf(c.after) + c.after.length);
        let items: string[] = [];
        // The JSON language server starts lazily; poll until its schema-driven completion arrives.
        await until(() => items.includes(c.suggests), `${c.suggests} offered in ${c.uri.path}`, 15_000, async () => {
          items = (await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', c.uri, at)).items.map(label);
        }).catch((e: Error) => assert.fail(`${e.message}; got ${items.join(', ')}`));

        const start = text.indexOf(c.from);
        assert.ok(await editor.edit((e) => e.replace(new vscode.Range(editor.document.positionAt(start), editor.document.positionAt(start + c.from.length)), '"formatVersion": 1')));
        await until(() => json(c.uri).some((d) => /string/i.test(d.message)), `a schema type error in ${c.uri.path}`, 15_000);
        assert.deepEqual(json(c.uri).filter((d) => /unable to load|problems loading/i.test(d.message)).map((d) => d.message), []);
        await vscode.commands.executeCommand('undo');
        await until(() => editor.document.getText() === text, 'undo of the bad formatVersion');
        await editor.document.save();
      }
    },
  ],
  [
    '#185: New Model from the Explorer right-click menu, with no editor open, writes the file and opens its canvas',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const uri = vscode.Uri.joinPath(root(), 'product/ledger.model.json');
      // The Explorer passes the clicked folder; the name argument stands in for the input box.
      await stateAfter(uri, (s) => s.doc?.model.name === 'Ledger', () => vscode.commands.executeCommand('stc.newModel', vscode.Uri.joinPath(root(), 'product'), 'Ledger'), 30_000);
      assert.match(readFileSync(uri.fsPath, 'utf8'), /"name": "Ledger"/);
    },
  ],
  [
    '#213: Compile Databricks DDL shows the settings, and turning CHECK constraints off saves it in the model',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const uri = vscode.Uri.joinPath(root(), 'product/product.model.json');
      const doc = await vscode.workspace.openTextDocument(uri);
      const before = doc.getText();
      const done = vscode.commands.executeCommand('stc.compileDdl', uri);
      const settings = (): { checks?: boolean } | undefined => JSON.parse(doc.getText()).settings.ddl;
      // Compile, Catalog, Schema, CHECK constraints: the fourth row. The list takes a moment to open.
      await new Promise((r) => setTimeout(r, 1000));
      for (let i = 0; i < 3; i++) await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      await until(() => settings()?.checks === false, 'CHECK constraints off in the model');
      // The save finishes after the document changes.
      await until(() => /"checks": false/.test(readFileSync(uri.fsPath, 'utf8')), 'CHECK constraints off on disk');
      // The list comes back after a change; closing it ends the command without compiling.
      await new Promise((r) => setTimeout(r, 1000));
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      await done;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), before);
      await vscode.workspace.applyEdit(edit);
      await doc.save();
    },
  ],
  [
    '#310: Generate SQL opens a new tab for a selection, and writes the whole model to the remembered folder without asking',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const uri = vscode.Uri.joinPath(root(), 'product/product.model.json');
      await stateAfter(uri, (s) => s.doc !== null, () => vscode.commands.executeCommand('vscode.openWith', uri, 'stc.modelEditor'), 30_000);
      const folder = vscode.Uri.joinPath(root(), 'generated-sql');
      await vscode.workspace.fs.createDirectory(folder);
      await api.setSqlFolder(uri, folder);
      const deploy = vscode.Uri.joinPath(folder, 'deploy.sql');
      const active = () => vscode.window.activeTextEditor?.document;

      await api.send(uri.toString(), { type: 'generateSql', ids: ['obj_loan'] });
      assert.equal(active()?.isUntitled, true);
      assert.equal(active()?.languageId, 'sql');
      assert.match(active()!.getText(), /^-- ALTER TABLE .*loan_account_number_fk/m);
      assert.equal((await vscode.workspace.fs.readDirectory(folder)).length, 0);
      // The unsaved tab would otherwise ask to be saved when a later test closes everything.
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

      await api.send(uri.toString(), { type: 'generateSql', ids: [] });
      assert.equal(active()?.uri.toString(), deploy.toString());
      assert.match(readFileSync(deploy.fsPath, 'utf8'), /^ALTER TABLE .*loan_account_number_fk/m);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.workspace.fs.delete(folder, { recursive: true });
    },
  ],
  [
    '#151: Learn more, a code in Problems and the command open the bundled guide; anything but a known topic is refused',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await stateAfter(customer(), (s) => s.doc !== null, () => vscode.commands.executeCommand('vscode.openWith', customer(), 'stc.modelEditor'), 30_000);
      const previews = () =>
        vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith('markdown.preview')).map((t) => t.label);
      const shows = (page: string) => until(() => previews().length === 1 && previews()[0]!.includes(page), `${page} in the preview (now ${previews().join(', ')})`, 15_000);
      const learnMore = (topic: unknown) => api.send(customer().toString(), { type: 'openGuide', topic } as never);

      for (const bad of ['../../README.md', 'https://example.invalid', 'concepts/history.md', undefined]) await learnMore(bad);
      await new Promise((r) => setTimeout(r, 500));
      assert.deepEqual(previews(), []);

      await learnMore('object.history');
      await shows('history.md');
      await vscode.commands.executeCommand('stc.openGuide');
      await shows('README.md');

      // The link on a Problems entry, run the way VS Code runs a command link.
      const text = doc().getText();
      const e = new vscode.WorkspaceEdit();
      e.replace(customer(), new vscode.Range(doc().positionAt(0), doc().positionAt(text.length)), text.replace('"vvlRef": "reference:vvl_country"', '"vvlRef": "vvl_missing"'));
      await vscode.workspace.applyEdit(e);
      let found: vscode.Diagnostic | undefined;
      await until(() => !!(found = vscode.languages.getDiagnostics(customer()).find((d) => codeOf(d) === 'VVL_UNKNOWN')), 'VVL_UNKNOWN in Problems');
      const { target } = found!.code as { target: vscode.Uri };
      assert.equal(target.scheme, 'command');
      await vscode.commands.executeCommand(target.path, ...(JSON.parse(decodeURIComponent(target.query)) as unknown[]));
      await shows('problem-codes.md');
      const back = new vscode.WorkspaceEdit();
      back.replace(customer(), new vscode.Range(0, 0, doc().lineCount, 0), text);
      await vscode.workspace.applyEdit(back);
      await doc().save();
    },
  ],
  [
    '#218: the walkthrough steps run commands that exist, and Open the Sample gives an editable copy, never replacing one',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      // Whether a walkthrough rendered is not visible to extensions; that its buttons run something is.
      const commands = await vscode.commands.getCommands();
      const steps: { description: string }[] = extension().packageJSON.contributes.walkthroughs[0].steps;
      for (const step of steps) assert.ok(commands.includes(/\(command:([^)]+)\)/.exec(step.description)![1]!), step.description);

      const installed = vscode.Uri.joinPath(extension().extensionUri, 'dist/sample/product/product.model.json').fsPath;
      const original = readFileSync(installed, 'utf8');
      const uri = vscode.Uri.joinPath(root(), 'stc-sample/product/product.model.json');
      // The Uri argument stands in for the folder dialog.
      const s = await stateAfter(uri, (s) => s.doc !== null, () => vscode.commands.executeCommand('stc.openSample', root()), 30_000);
      assert.deepEqual(s.diagnostics, []);
      const ops = [{ op: 'addObject', name: 'Branch', layers: ['logical'] }];
      await stateAfter(uri, (s) => names(s).includes('Branch'), () => api.send(uri.toString(), { type: 'ops', baseVersion: s.version, ops: ops as never }));
      const edited = readFileSync(uri.fsPath, 'utf8');
      assert.match(edited, /"name": "Branch"/);
      await vscode.commands.executeCommand('stc.openSample', root());
      assert.equal(readFileSync(uri.fsPath, 'utf8'), edited, 'a second run keeps the edited copy');
      assert.equal(readFileSync(installed, 'utf8'), original, 'the installed sample is untouched');
    },
  ],
  [
    '#311: importing DDL with the simple save dialog writes one .model.json and opens the table of names',
    async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const files = vscode.workspace.getConfiguration('files');
      await files.update('simpleDialog.enable', true, vscode.ConfigurationTarget.Global);
      const uri = vscode.Uri.joinPath(root(), 'lnd.model.json');
      const shown: string[] = [];
      const off = api.onPost((u, m) => u === uri.toString() && m.type === 'show' && shown.push(m.view));
      try {
        const sql = vscode.Uri.joinPath(root(), 'lnd.sql');
        writeFileSync(sql.fsPath, 'CREATE TABLE main.lnd.LN_MST (LN_NO STRING NOT NULL, CONSTRAINT pk_ln PRIMARY KEY (LN_NO));');
        void vscode.commands.executeCommand('stc.importDdl', sql);
        await new Promise((r) => setTimeout(r, 1500)); // the dialog takes a moment to open
        await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
        const saved = () => readdirSync(root().fsPath).filter((f) => f.startsWith('lnd') && f !== 'lnd.sql');
        await until(() => saved().length > 0, 'the imported model on disk', 15_000);
        assert.deepEqual(saved(), ['lnd.model.json']);
        await until(() => shown.includes('names'), 'the table of names to open', 15_000);
      } finally {
        off.dispose();
        await files.update('simpleDialog.enable', undefined, vscode.ConfigurationTarget.Global);
      }
    },
  ],
];

export async function run(): Promise<void> {
  api = (await extension().activate()) as TestApi;
  assert.ok(api, 'activate returned the test API (STC_EXTENSION_TEST=1)');
  const failed: string[] = [];
  for (const [name, test] of tests) {
    try {
      await test();
      console.log(`  ok   ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`  FAIL ${name}\n${e instanceof Error ? e.stack : String(e)}`);
    }
  }
  if (failed.length) throw new Error(`${failed.length} of ${tests.length} integration test(s) failed`);
}
