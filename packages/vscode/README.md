# @stc/vscode

The VS Code extension (P1). It opens `*.model.json` in the STC canvas (`@stc/canvas`) as a Custom Text Editor. The `TextDocument` is the source of truth, and all model logic runs in `@stc/core`, called in-process. The extension never shells out to `stc` (ARCHITECTURE §9).

## Behaviour

- **Canvas edits.** The canvas posts `{type:'ops', baseVersion, ops}`. When `baseVersion` matches the document version, the host runs `core.applyText` and writes the result as one minimal `WorkspaceEdit` (common prefix and suffix trimmed), which is one undo step, and then saves the file (D52). A stale `baseVersion` is answered with `rejected` and fresh `state`. A batch that core refuses is answered with `rejected` plus core's diagnostics, and the file is not touched. Batches run one at a time.
- **Text edits, undo/redo, git checkout and CLI writes** reach the canvas through `onDidChangeTextDocument`. The document is re-parsed after 100 ms and `state` is posted. The state that follows the canvas's own batch is posted immediately and is not sent a second time.
- **Invalid documents.** `state.doc` is `null` when the text does not load, so the canvas shows its error banner and editing is disabled. Validator diagnostics go to the Problems panel with line ranges (`attachRanges`). The ranges are added after the state is posted, so the pointer-map parse is not on the sync path.
- **Registry.** The `registry.json` nearest above the model is loaded with every registered model. Open, possibly dirty, documents are used in place of the files on disk (ARCHITECTURE §8).

## Commands

| Command | Does |
|---|---|
| `STC: New Model` | Prompts for a name and writes `<slug>.model.json` next to the active model, or in the first workspace folder. It goes through the same load, validate and serialize path as `stc init`, then opens the file on the canvas. |
| `STC: Validate` | Validates the active model against the workspace registry and puts the results in the Problems panel. |
| `STC: Physicalize` | Regenerates the physical section (`physicalizeText`) as one undoable edit and saves it. A refusal goes to the Problems panel. |
| `STC: Open Registry Landscape` | For now this opens `registry.json` as text. The landscape canvas view comes with #21. |
| `STC: Reopen as Text` | Reopens the canvas tab in the JSON text editor. It is also on the editor title bar. |

## Build and run

`pnpm --filter @stc/vscode build` type-checks the package and bundles `src/extension.ts`, with core, into `dist/extension.cjs`. It also copies the canvas webview bundle to `dist/webview.{js,css}`. Build `@stc/canvas` first; `pnpm -r build` does this in dependency order. To try the extension, open this folder in VS Code and run it as an extension development host (`--extensionDevelopmentPath=packages/vscode`).

## Tests

- `test/session.test.ts` covers the protocol: stale `baseVersion`, rejected batches, one edit and one undo entry per batch, byte parity with `applyText`, echo skipping and batch ordering. It also checks that diagnostic ranges land on the right lines.
- `test/registry.test.ts` covers registry discovery and dirty-document overrides.
- `test/perf.test.ts` times a generated 500-object / 10,000-attribute model. The host must open it in under 3 s, and one op batch must reach state in under 500 ms. CI allows twice these times.
