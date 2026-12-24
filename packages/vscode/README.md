# @stc/vscode

New to STC? Read the [user guide](https://github.com/mickyopenigen/STC/blob/main/docs/guide/README.md). This page is for people who work on the extension.

The VS Code extension (P1). It opens `*.model.json` in the STC canvas (`@stc/canvas`) as a Custom Text Editor. The `TextDocument` is the source of truth, and all model logic runs in `@stc/core`, called in-process. The extension never shells out to `stc` (ARCHITECTURE §9).

## Behaviour

- **Canvas edits.** The canvas posts `{type:'ops', baseVersion, ops}`. When `baseVersion` matches the document version, the host runs `core.applyModelText`, which applies the ops and, unless the batch only touches diagrams or object tags, re-physicalizes the result (D63; `stc apply` shares it, D73), so the editor never leaves physical drift. It writes the result as one minimal `WorkspaceEdit` (common prefix and suffix trimmed), which is one undo step for the logical change and its regenerated physical section, and then saves the file (D52). If physicalization refuses, the logical edit is still written and the diagnostic shows (ARCHITECTURE Decision 4). A stale `baseVersion` is answered with `rejected` and fresh `state`. A batch that core refuses is answered with `rejected` plus core's diagnostics, and the file is not touched. Batches run one at a time.
- **Text edits, undo/redo, git checkout and CLI writes** reach the canvas through `onDidChangeTextDocument`. The document is re-parsed after 100 ms and `state` is posted. The state that follows the canvas's own batch is posted immediately and is not sent a second time.
- **Invalid documents.** `state.doc` is `null` when the text does not load, so the canvas shows its error banner and editing is disabled. Validator diagnostics go to the Problems panel with line ranges (`attachRanges`). The ranges are added after the state is posted, so the pointer-map parse is not on the sync path.
- **Problems, hints and quick fixes (#89).** Every diagnostic carries a hint (core's specific one, else its code's generic `fix`), shown inline in Problems as `<message> Fix: <hint>`; hovering its range shows the code's `explain` text. The light bulb offers each diagnostic's `fixes` (drift carries `Run stc physicalize` only when physicalize can run; while an error blocks it, the drift hint names that error instead, #117); a fix applies through `batchEdit` (the same path as a canvas batch) as one edit and one undo step, and is refused if the document changed since it was offered. On a pinned name that breaks the naming style, the first fix is **Follow the logical name**, and **Follow the logical names in the whole model** runs `STC: Unpin Table and Column Names`; a fix whose generated name is already used is refused and the file stays as it was. Warnings silenced in `settings.diagnostics` never reach Problems or the canvas.
- **User guide (#151).** The build copies `docs/guide` to `dist/guide`, so the pages match the installed version and need no network. The canvas's **Learn more** links post `{type:'openGuide', topic}`; the code of a Problems entry is a `command:stc.openGuide` link with the same kind of topic. A topic is a key of `GUIDE_TOPICS` (`@stc/canvas/guide`, the one map from the product to guide sections) or a problem code. Anything else is refused, so neither can open a path or a URL. Pages open in VS Code's Markdown preview, which scrolls to the heading in the URI's fragment.
- **Registry.** The `registry.json` nearest above the model is loaded with every registered model. Open, possibly dirty, documents are used in place of the files on disk (ARCHITECTURE §8).
- **Ghosts.** `state.ghosts` holds every `<modelId>:<objectId>` object the model's diagrams place or registry links join, resolved from the registry with its JSON pointer, so ghost nodes show the object and "Open source model" goes to it.
- **List uses in other models.** `state.vvlUsesElsewhere` says where other registered models use this model's lists, so the canvas does not delete one they need. When another model or the registry changes (unsaved text, or the file on disk), a visible canvas looks again after 500 ms of quiet, a hidden one when it is next shown, and state is posted only if the uses changed. A registered model that is missing or does not load cannot be checked.

## Getting started

The **Get started with STC** walkthrough (`contributes.walkthroughs`) has four steps: New model, Import Databricks DDL, Open the sample and Read the user guide. Each has a button that runs the command below. After install it is listed as new on the VS Code Welcome page (**Help > Welcome**); VS Code decides whether to also open it by itself. It can always be opened with **Welcome: Open Walkthrough…** in the Command Palette. The first three buttons also show in the Explorer while no folder is open.

## Commands

| Command | Does |
|---|---|
| `STC: New Model` | Also in **File > New File…**, on the Explorer right-click menu for a folder, and as a button in the Explorer when no folder is open. Prompts for a name and writes `<slug>.model.json` in the right-clicked folder, else next to the active model, else in the first workspace folder; with no folder open it asks where to save. It goes through the same load, validate and serialize path as `stc init`, then opens the file on the canvas. |
| `STC: Validate` | Validates the active model against the workspace registry and puts the results in the Problems panel. |
| `STC: Physicalize` | Regenerates the physical section (`physicalizeText`) as one undoable edit and saves it. A refusal goes to the Problems panel. |
| `STC: Unpin Table and Column Names` | Removes every pinned table, column, foreign key column and link table name from the active model (importing DDL pins them), so they are generated from the logical names again. One undoable edit; physical types and other settings stay. A pin stays when the generated name is already used or not allowed: the notification counts those and the **STC** output channel says why. Names pinned on registry links stay, since they live in `registry.json`. |
| `STC: Open Registry Landscape` | Opens the active model's canvas (or, with none active, the first model in the workspace registry) in the landscape view: registry models as clusters with the links between them. |
| `STC: Import Databricks DDL…` | Also on the Explorer right-click menu for `*.sql` files. Reads the DDL, asks where to save the new `.model.json` (it never replaces an existing file), and opens it on the canvas with the table of names, to rename everything at once. Anything that could not be carried over exactly is listed in the **STC** output channel, with a notification. It runs the same steps as `stc import ddl` (`@stc/generators`, in-process). Adding to an existing model (`--into`) stays CLI-only. |
| `STC: Open the Sample…` | Asks for a folder, copies the fictional retail-lending example into a new `stc-sample` folder there, and opens its product model on the canvas. The copy is the user's to edit; the installed files are not touched, and an existing `stc-sample` folder is never replaced. The build copies the example from `examples/retail-lending/models` to `dist/sample`. |
| `STC: Open the User Guide` | Opens the bundled user guide in the Markdown preview. |
| `STC: Compile Databricks DDL…` | Also on the editor title bar of a `*.model.json`. First shows the model's catalog, schema and CHECK constraint settings; choosing one changes it and saves it in the model (one undoable edit), so the CLI uses it too. Then asks for a folder, writes `deploy.sql` and `tables/*.sql` into it (replacing files of the same name), and opens `deploy.sql`, like `stc compile ddl-databricks --mode create`. A model with errors is refused and the errors go to the Problems panel. Alter mode stays CLI-only. The folder is remembered per model in the workspace and offered first the next time. The canvas's **Generate SQL** button with nothing selected runs the same command, but writes straight to the remembered folder while it exists. With objects selected, it opens their SQL in a new unsaved tab instead and writes no file (#310). |
| `STC: Reopen as Text` | Reopens the canvas tab in the JSON text editor. It is also on the editor title bar. The text editor checks and completes the file against the bundled JSON Schemas (see below). |

## JSON Schemas in the text editor

The build copies `@stc/schema`'s JSON Schemas to `dist/schemas`, and `jsonValidation` maps `*.model.json` to the model schema. That alone is not enough: VS Code loads a file's own `$schema` URL first, and the placeholder host `https://schemas.stc.invalid/` (D53) never resolves ("Unable to load schema"). Only the `json.schemas` setting can give a schema for a URL, so on activation the extension adds one entry per STC `$schema` URL (model, registry, DQ) to the **user** settings, each a `$ref` to the `file:` URI of the bundled schema. The user's own entries for those URLs are left alone; entries an earlier version of the extension wrote are updated. It has to be a `file:` URI: VS Code opens any other kind as a document and closes it after 3 minutes, and the warning then appears on files that are fine (#208). Remove this once the schemas have a real host (#189). `registry.json` is not in `jsonValidation`: the name is too common, and STC's registry files name their schema in `$schema`.

## Build and run

`pnpm --filter @stc/vscode build` type-checks the package and bundles `src/extension.ts`, with core, into `dist/extension.cjs`. It also copies the canvas webview bundle to `dist/webview.{js,css}`. Build `@stc/canvas` first; `pnpm -r build` does this in dependency order. To try the extension, open this folder in VS Code and run it as an extension development host (`--extensionDevelopmentPath=packages/vscode`).

## Tests

P1's acceptance criteria map to tests as follows (`test/acceptance.test.ts` lists the same map in its header):

| Criterion (briefs/P1-canvas.md) | Test |
|---|---|
| 1. Every example renders; layer toggle | `test/acceptance.test.ts` AC1, through the real host; `packages/canvas/test/render.test.tsx` |
| 2. One op batch per action; file equals `stc apply` | `test/acceptance.test.ts` AC2: the canvas `App` wired to `Session`, every batch compared with the CLI's `apply`, which re-physicalizes the same way (D63, D73) on a copy of the examples (`test/harness.ts`) |
| 3. Text edit reaches the canvas within 500 ms; checkout reloads | `test/acceptance.test.ts` AC3; real VS Code: `integration/suite.ts` |
| 4. No canvas path modifies a physical object | `test/acceptance.test.ts` AC4; `packages/canvas/test/render.test.tsx`, `edit.test.tsx` |
| 5. Sub-grid drag, no file change | `test/acceptance.test.ts` AC5 (a real React Flow drag); `packages/canvas/test/layout.test.ts` |
| 6. Undo/redo byte-identical | `test/acceptance.test.ts` AC6; real VS Code undo stack: `integration/suite.ts` |
| 7. 500 objects / 10,000 attributes open < 3 s, pan interactively | `test/perf.test.ts`; panning in a real webview is the manual check below |
| 8. Problems panel line ranges | `test/session.test.ts` "diagnostic ranges"; real Problems panel: `integration/suite.ts` |

Models have no diagrams until an op can create one (#64), so the diagram criteria (2 for auto-layout and drags, 5) run on a test fixture that adds a diagram.

**Manual check (criterion 7, panning).** Generate the perf model (the `bigModel()` ops in `test/perf.test.ts`, applied with `stc apply`), open it on the canvas and drag the pane: it must follow the pointer without visible stutter. All 500 nodes and 10,000 attribute rows mount on open (fit-view zooms out to show them all). A pan only changes the viewport transform, so rows are not virtualized.

**Performance trend.** `test/perf.test.ts` appends each measurement (`host.open`, `host.sync`, `canvas.render`, `canvas.update`, `canvas.panStep`) as a JSON line to `$STC_PERF_LOG`. CI sets it, prints the lines in the job summary and uploads them as the `perf-<os>` artifact. Budgets are soft in CI (2x).

**Integration (`pnpm --filter @stc/vscode test:integration`).** Downloads VS Code 1.95.3 into `.vscode-test/`, builds `integration/suite.ts` and runs it against a temporary repository of the examples with a second branch. It covers a new model and every example opening with zero problems (and staying that way once VS Code closes cached documents), open, op batch to saved edit, undo/redo, text edit to state within 500 ms, branch checkout, the landscape command, a DDL import saved from VS Code's own save dialog (one `.model.json`, the table of names opens), Problems ranges, a Problems quick fix with its hover, unpinning one name and the whole model, schema checks and completion for a model and `registry.json` opened as text (no "Unable to load schema"), New Model from the Explorer menu with no editor open, the walkthrough's commands, an edited copy of the sample, and the user guide opening from the canvas, Problems and the command. Where the preview has scrolled to is a manual check, like the walkthrough. Whether the walkthrough page renders is a manual check: extensions cannot see it. The extension returns a test API from `activate` only when `STC_EXTENSION_TEST=1`. Run `pnpm -r build` first; on Linux without a display use `xvfb-run -a`. CI runs it on Linux.

Unit tests:

- `test/session.test.ts` covers the protocol: stale `baseVersion`, rejected batches, one edit and one undo entry per batch, the table of names, byte parity with `applyText`, echo skipping and batch ordering. It also checks that diagnostic ranges land on the right lines.
- `test/registry.test.ts` covers registry discovery and dirty-document overrides.
- `test/manifest.test.ts` checks the New Model menu, New File, welcome and walkthrough entries, that the bundled sample and user guide equal their sources, and that the schemas `jsonValidation` and `stc-schema:` point at are in `dist/schemas` with the `$id` the extension registers.
- `test/ddl.test.ts` checks that the Import and Compile Databricks DDL commands produce the same model, unmapped items, plain report and SQL files as `stc import ddl` and `stc compile ddl-databricks --mode create`, that changing a compile setting saves it in the model, that compile refuses a model with errors, and that a selection gives one script.
- `test/perf.test.ts` times a generated 500-object / 10,000-attribute model: host open (< 3 s), op batch to state (< 500 ms), canvas first render (< 3 s), canvas re-render after an edit (< 500 ms) and a pan step (< 50 ms).
