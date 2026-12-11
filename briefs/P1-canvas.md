# Brief P1 — VS Code extension and canvas

**Goal:** humans design and review models visually. The canvas is a view and an op-emitter over the same model file; it holds no logic of its own.
**Prerequisite:** P0 complete. **Read first:** docs/SPEC.md §1, §3, §5, §5.1; CLAUDE.md.

## Scope

### 1. Extension (`packages/vscode`)
- Custom Text Editor for `*.model.json`; "Reopen as text" keeps raw JSON available.
- Source of truth is the VS Code `TextDocument`. Canvas edits → ops → `core.apply` → serializer → `WorkspaceEdit`. External text edits / git checkout → re-parse → push new state to the webview.
- Invalid JSON or schema errors: canvas shows an error banner with problems; editing is disabled until fixed. Validator errors also go to the Problems panel as diagnostics with line ranges.
- Undo/redo goes through VS Code's document undo stack (one op batch = one undo step).
- Commands: `STC: New Model`, `STC: Validate`, `STC: Physicalize`, `STC: Open Registry Landscape`.
- Extension and CLI share `core`; the extension never shells out to `stc`.

### 2. Canvas (`packages/canvas`)
- React + `@xyflow/react`. Nodes = objects (header + attribute rows with key icons, type, VVL badge); edges = relationships with crow's-foot cardinality and optionality.
- **Layer toggle:** Conceptual / Logical / Physical. Conceptual hides attributes; Physical is **read-only** (D23), with tooltips that say which logical object or parameter drives each element and a "Go to source" action.
- Create/edit: add object, add/reorder/delete attributes, set type and keys, assign VVL (picker over local + imported VVLs), draw relationships by dragging between attributes or objects, set cardinality/optionality, set physicalization pattern and params in a side panel.
- **Properties panel** for full meta-model fields (SPEC §6) on objects and attributes.
- **VVL manager:** list, create, edit values, deprecate values; shows where each VVL is used.
- **Ghost nodes:** imported cross-model objects render read-only, styled distinctly, with "Open source model."
- **Diagrams:** multiple named diagrams per model; auto-layout action (dagre or elk); grid snap 20px.
- **Landscape view:** registry models as clusters with registry links between them.
- Search / jump to object; keyboard shortcuts for add attribute, delete, rename.
- Theme: follow VS Code theme tokens (light/dark/high contrast).

## Acceptance criteria
- [ ] Opening every example model renders without errors; layer toggle works.
- [ ] Each canvas action produces exactly one op batch, and the resulting file equals what `stc apply` produces for the same ops (shared test harness).
- [ ] Editing the JSON in a text editor updates the open canvas within 500 ms; checkout of another branch reloads cleanly.
- [ ] No canvas path can modify a physical object (test: attempted edit emits no op).
- [ ] Dragging a node by less than the grid size produces no file change.
- [ ] Undo/redo restores byte-identical files.
- [ ] A 500-object / 10,000-attribute generated model opens in under 3 s and pans at interactive speed (virtualize attribute rows if needed).
- [ ] Problems panel shows validator errors with correct line ranges.

## Non-goals
Real-time collaboration, comments, DDL preview, Noosphere editing UI, Cogitator UI, theming beyond VS Code tokens, other IDEs.
