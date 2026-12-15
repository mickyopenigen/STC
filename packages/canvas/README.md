# @stc/canvas

The diagram webview for `*.model.json` (P1). It renders host state and emits messages. It holds no model state and applies no ops (ARCHITECTURE §9, Decision 11).

## Protocol (`src/protocol.ts`)

| Direction | Message | Meaning |
|---|---|---|
| host → canvas | `{ type: 'state', version, doc, diagnostics, registry?, physicalStale }` | The latest parse of the TextDocument. `doc: null` means the text is invalid, so the canvas shows `diagnostics` instead. |
| host → canvas | `{ type: 'rejected', baseVersion, diagnostics }` | An op batch was refused. Fresh `state` follows. |
| canvas → host | `{ type: 'ready' }` | The webview is listening. Reply with `state`. |
| canvas → host | `{ type: 'ops', baseVersion, ops }` | One user action: one batch, one `WorkspaceEdit`, one undo step. Never targets physical elements (D23). |
| canvas → host | `{ type: 'goToSource', location }` | Reveal a model or registry location (`SourceLocation` from `@stc/core/query`). |

## Layers

- **Conceptual** shows objects whose `layers` include `conceptual`, without attributes.
- **Logical** shows objects with attribute rows: a key icon, the type, a required marker and a VVL badge.
- **Physical** shows the generated tables and is read-only. Hovering over or focusing a table or column shows what drives it (`drivenBy`), with "Go to source" links.

Edges use crow's-foot ends derived from `cardinality`.

## Build outputs

- `dist/lib`: the protocol types, view model and components, for the extension and the later `publish` package.
- `dist/webview/webview.{js,css}`: the webview bundle. The VS Code host loads it into its own CSP'd HTML with a `<div id="root">`.

## Harness

`pnpm --filter @stc/canvas dev` serves `index.html`, which renders every model under `examples/` through a fake host and shows the last message the canvas posted.
