# @stc/canvas

The diagram webview for `*.model.json` (P1). It renders host state and emits messages. It holds no model state and applies no ops (ARCHITECTURE §9, Decision 11).

## Protocol (`src/protocol.ts`)

| Direction | Message | Meaning |
|---|---|---|
| host → canvas | `{ type: 'state', version, doc, diagnostics, registry?, physicalStale, ghosts? }` | The latest parse of the TextDocument. `doc: null` means the text is invalid, so the canvas shows `diagnostics` instead. `ghosts` holds `{ ref, object, path }` for each `<modelId>:<objectId>` ref the model's diagrams place, resolved from the registry; without it, ghost nodes show only the object id. |
| host → canvas | `{ type: 'rejected', baseVersion, diagnostics }` | An op batch was refused. Fresh `state` follows. |
| host → canvas | `{ type: 'show', view: 'landscape' }` | Switch to the landscape view (`STC: Open Registry Landscape`). View state only. |
| canvas → host | `{ type: 'ready' }` | The webview is listening. Reply with `state`. |
| canvas → host | `{ type: 'ops', baseVersion, ops, physicalize? }` | One user action: one batch, one `WorkspaceEdit`, one undo step. Never targets physical elements (D23). `physicalize: true` (a diagnostic fix's flag) regenerates physical even for an empty or layout-only batch. |
| canvas → host | `{ type: 'goToSource', location }` | Reveal a model or registry location (`SourceLocation` from `@stc/core/query`). |
| canvas → host | `{ type: 'openGuide', topic }` | Open the user guide at a topic: a key of `GUIDE_TOPICS` or a problem code (`src/view/guide.ts`). The host checks it with `isGuideTopic`. |

## Layers

- **Conceptual** shows objects whose `layers` include `conceptual`, without attributes.
- **Logical** shows objects with attribute rows: a key icon, the type, a required marker and a code list badge.
- **Physical** shows the generated tables and is read-only. A table's pattern shows beside its name unless it is the default `1:1`. Hovering over or focusing a table or column shows what drives it (`drivenBy`), with "Go to source" links. Tables can be moved: the diagram stores their positions by `tbl_` ID (D65), which is presentation only. A table the diagram does not place sits where its object sits. Key columns carry tags read from the stored layer: `PK`, whose tooltip says what the key is and what references it (or "Not referenced by any table yet"), and `FK → account.account_sk`, whose tooltip names the relationship and every column pair; clicking an FK tag selects and centres the referenced table. An edge's tooltip says which table holds the key and lists the column pairs.

**Diagrams by tag (D66).** A diagram with tags shows only objects carrying at least one of them (and their tables), using `diagramView` from `@stc/core/query`; without tags it shows everything. A relationship to an object the diagram leaves out is a short dashed stub on the shown object, labelled with the other object's name; clicking it switches to a diagram whose tags include that object, or, if none does, to **All objects** (a picker entry offered when every diagram has tags; its positions are not saved). An empty filtered diagram names its tags. Ghost nodes still come from the diagram's `nodes`.

Edges use crow's-foot ends derived from `cardinality`, plus an inner circle (optional) or bar (mandatory) from `fromOptional` / `toOptional` (D58: `fromOptional` is drawn on the `to` end, `toOptional` on the `from` end; nothing when unspecified). Registry links are drawn between objects on the same diagram. A relationship's or registry link's tooltip says it in a sentence ("Each Account has zero or more Loan; each Loan belongs to exactly one Account."; "many" and "one" when optionality is unspecified), built by `relationshipSentence` in `src/view/sentence.ts`. On the logical layer a relationship's tooltip also says which end holds the FK and via which columns ("Loan holds the foreign key: Loan → Account via account_number"), from `fkMappings` in `@stc/core/query`.

Lines are routed at right angles round the boxes, and each label sits on its line where it covers no box and no other label when there is room (`src/view/route.ts`). Routes are worked out from the box positions each time and never stored. While a box is dragged its own lines are drawn directly, then routed again on the drop.

**Learn more.** Fields, param groups, the Keys section and each problem link to the user guide when `App` gets an `openGuide(topic)` callback; without one, no link shows. The webview and the harnesses post `openGuide`; another host can turn the topic into its own link with `guidePage(topic)`, which gives a `page#heading` under `docs/guide`. Add a topic to `GUIDE_TOPICS` only where the guide says more than the help text; `test/guide.test.tsx` fails when a heading it points at is renamed.

**Focus.** Selecting an object fades everything more than **Connection depth** links away. While anything is faded, a note at the top right says "Showing Loan and its neighbours." with a **Show all** button that clears the selection.

**Keys.** A relationship's properties have a Keys section (#145): who holds the FK, each column pair with what it references (the parent's business key or surrogate key) and whether its name is pinned, comes from an attribute declared with `fkOf`, is shared with another relationship's foreign key or is named from the link (D75), plus the **Part of <child>'s key** box (D75) and a link to the parent's key settings. It comes from a fresh physicalize run (`fkMappings`), so it is right even when the stored physical layer is stale. The wording is shared with the physical tags (`src/view/keys.ts`). While a connect drag is in progress a hint says which end becomes what.

## Editing

Every action posts one `ops` batch at the state's `version`; the host applies it. Nothing here edits a physical table or a ghost.

| Action | Ops |
|---|---|
| Drag an object, ghost or physical table | `setLayout` with every shown node, snapped to the 20-unit grid; tables by `tbl_` ID (D65), never touching the `physical` section. Table nodes whose table no longer exists, and objects or tables the diagram's tags no longer select, are dropped. A drop within half a grid step of the start posts nothing. With no diagram, offers **New diagram** seeded with the dropped layout instead. |
| **Auto-layout** (ELK layered, left to right, parents before children; a layout too wide for a screen wraps into rows) | `setLayout` for the chosen diagram; positions are grid-snapped and deterministic, and a re-run keeps the top-to-bottom order of what is drawn. With no diagram, offers **New diagram** seeded with the auto-layout instead. |
| **New diagram**, then **Create diagram** | `addDiagram` with the name, the **Only show objects tagged** tags (comma-separated, trimmed and deduped; empty means every object) and every shown node it selects at its drawn place (plus the current diagram's nodes on other layers). Core assigns the `dgm_` id; the canvas switches to the new diagram when the host's state arrives. |
| **Edit diagram**, then **Save** | One `updateDiagram`: `set.name` and/or `set.tags`, or `unset: ["tags"]` when the tags are cleared (nothing when unchanged) |
| Object properties: **Tags** (comma-separated) or an **Add a tag** suggestion (`settings.tags` plus tags in use) | `updateObject` `set.tags` (trimmed, deduped), or `unset: ["tags"]` when cleared. A `TAG_UNDECLARED` warning shows under the field in plain words. The host skips re-physicalizing a tags-only batch. |
| `A` on a selected or focused object (logical) | `addAttribute` named "New attribute" ("New attribute 2", … when taken), type `string`; the new row is then selected with the rename bar open (Escape keeps the name). That bar takes the same shorthand as **Add attribute** in the panel, for one attribute: `updateAttribute` with the name, type and key it gives |
| `F2`, then **Rename**; or the panel's **Name** field | `updateObject` / `updateAttribute` `set.name`. When its table or column would get another name, or is pinned to another one (as after importing DDL), a prompt shows old and new name, and any other column that changes with it, such as foreign key columns in other tables. **Rename the table too** posts the rename; a pinned name is unpinned in the same batch (`physicalize: 'required'`, so a name already in use refuses the whole batch). **Keep the name** has the focus and posts the rename plus the `setPhysicalization` pins that keep every name as it is, as one batch. **Cancel** or `Escape` posts nothing. Placeholder names ("New object", "New attribute") and tables that are not in the physical section yet do not ask. Renaming a relationship that names a link table or foreign key column asks the same. |
| `Delete` / `Backspace` on an object | `removeRelationship` for its relationships, `setLayout` without it for each diagram that places it, then `removeObject` (core still refuses other references). On a focused attribute row: `removeAttribute`. |
| Toolbar **Add object** | `addObject` on the current layer; on a diagram with tags, with `fields.tags` set to its first tag so the object stays shown. On a diagram the same batch has a `setLayout` that puts it in the nearest free place to the selected (or last selected, or last) object. Without a diagram it is placed the same way but no position is saved |
| Drag from object A's handle onto object B (anywhere on the box) | `addRelationship` `1:N` with `from` A (the one side, where the drag starts, #210) and `to` B (B references A), named "B A", with the id core would assign and no pattern (D62). `fromOptional: true, toOptional: false`: each A has zero or more B, each B belongs to exactly one A (#220). Physicalizes to a NOT NULL FK column on B's table. An object linked to itself gets `toOptional: true` and a nullable FK column, because the top of a tree has no parent (#261); core names that column after the relationship (#267). |
| The box shown where a link was dropped | The relationship sentence below, plus **Swap direction**, which here swaps only `from` and `to`, so the sentence keeps its counts. `Escape` or a click elsewhere closes it and keeps the link (view state only). |
| Drag from an attribute row of A (right handle, shown on hover) onto B's key row or B | One batch: `addRelationship` with `from` B and `to` A (A references B), otherwise as above, then `updateAttribute` `set.fkOf { relationship, attr? }` declaring the attribute as the FK (D43); `attr` is the key row dropped on. Core checks the types (`FK_ATTRIBUTE_INVALID`). |
| Physical layer: drag from a column of a table onto a key column (or the table) of another | The same logical ops: tables resolve to the object they realize, columns to the attribute they realize. Tables of relationships, registry links and ghost nodes are not drop targets (tooltip). Physical regenerates in the host (D63). |
| `Escape` during a connect drag | Cancels it; nothing is posted |
| Object properties: "**Loan references** [choose the parent]", then **Add relationship** | The object → object batch above, with the chosen object as the one side (the keyboard path). Typing filters the list: the exact name first, then names that start with the text, then the rest; Enter picks. The button is off until a parent is chosen. Once added, the relationship sentence and **Swap direction** show under the form, as where a link was dropped. |
| Adding a relationship (drag or form) between two objects that already have one in either direction, or from an object to itself | Asks first, naming the existing relationships (#211). Yes posts the batch unchanged; **Cancel** or `Escape` posts nothing. |
| Click a node header or attribute row | Selects it and opens the properties panel beside the diagram (below it when the canvas is narrow); view state only. Focus stays on the node, so the shortcuts keep working; **⋯** and Enter also move focus into the panel |
| Click a relationship edge | Selects it (view state only); double-click opens its properties |
| **+ Add attribute** at the bottom of a node (Logical) | `addAttribute`, like A |
| Keys section: **Part of Instalment's key** (named after the child) | The `setIdentifying` batch from core, one undo: on puts every FK column in the child's primary key, off only unsets the key role. Partly when only some of the parent's key is in it; a click adds the rest. Disabled, with the reason, where the child cannot take the parent's key. |
| Keys section: **Swap direction** | `updateRelationship` setting `from` and `to` swapped, each optionality flag moving with its end (`unset` when the other end had none). Disabled, with the reason, while an attribute declares the FK (`fkOf`), which core would refuse. |
| Properties panel fields (SPEC §6) | `updateObject` / `updateAttribute` / `updateRelationship` with `set`, or `unset` when cleared; the **Code list** picker (local plus imported lists) uses `assignVvl`; layers use `setLayers` |
| Relationship sentence: "Each A has [zero or more, one or more, at most one, exactly one] B; each B belongs to [exactly one, at most one, zero or more, one or more] A" | One `updateRelationship` setting only what changed of `cardinality` and that half's `fromOptional` / `toOptional`. "Zero or more" or "one or more" in the second half makes it M:N. An optionality nobody set shows as "(minimum not set)" and is never written by the other half. "Has one, belongs to many" is not offered: that is 1:N the other way round, so use **Swap direction**. |
| Panel attribute list: **Up** / **Down** / **Delete** | `moveAttribute` / `removeAttribute` |
| Panel **Add attribute** (or Enter in its name box; Shift+Enter or a paste makes more lines) | One batch with one `addAttribute` per line (#215). `due_date: date` gives the type, `loan_number*` marks it `keyRole: primary`, and both combine: `loan_number*: string(16)`. Types are written as rows show them, and `decimal` alone means `decimal(18,2)`. A line's type wins over the dropdown, which goes back to `string` after each add. A line that cannot be read is named under the box, and nothing is added until it is fixed. |
| Panel physicalization pattern and params (JSON) | `setPhysicalization` (`null` when cleared) |
| `/` or `Ctrl+F` | Focuses **Search objects**; `Enter` selects and centres the first match |
| **Code lists** panel (VVLs in the model) | `addVvl`, `updateVvl` (name), `addVvlValue`, `updateVvlValue` (label), `deprecateVvlValue`; each list names the attributes using it, with "Go to source". **Add values** takes pasted `CODE - Label` or `CODE<tab>Label` lines as one batch of `addVvlValue`, naming the lines it skips; **Attach** / **Replace list** emits `assignVvl`; **Delete list** emits `removeVvl`, or names what still uses the list and emits nothing. Uses in other registered models count too, including an import no attribute uses (`state.vvlUsesElsewhere`, from the host) |

**Advanced.** Each panel folds its specialist fields into one collapsed Advanced section: Grain, Volume estimate, Keep history, Implements, Rules and Physicalization on an object; the JSON fields on an attribute; Physicalization on a relationship. The Conceptual layer leaves the section out, and the values stay in the model. An error inside it always shows it, open. **Keep history** sets `physicalization.history`, which stores a row per version. The object's `temporalPattern` is only a note: the panel neither shows nor changes it (#256).

Panel text fields commit on blur or Enter and only when the value changed; invalid numbers or JSON show an inline error and post nothing. Expressions, rules and distribution hints are edited as JSON. Op builders live in `src/edit/ops.ts` (layout ops in `src/view/layout.ts`).

**Problems.** Nodes and relationship edges carry error/warning count badges (`--stc-error`, `--stc-warn`). A collapsible Problems drawer (open while there are errors, unless the only cause is objects without attributes yet; it and the banners float over the top-left of the canvas) lists every diagnostic grouped by object, with its hint and quick-fix buttons, in names rather than IDs and with the panel field to change (#207; `problemText` and `problemHint`, which the extension's notifications share through `@stc/canvas/problems`). `plainText` holds the canvas's own words, picked by code and path; any other code shows core's message with names for IDs and field names for JSON pointers. Field labels and help live in `src/view/fields.ts`: the canvas has its own help for the physicalization params, not the schema's descriptions; a fix posts its `ops` as one batch (with `physicalize` when the fix asks). Clicking a row selects the element, centres it and opens its properties at the attribute when the diagnostic points into one. The drawer replaces the error banner, which remains only when the model cannot be shown (`doc: null`) and for rejected batches. Mapping lives in `src/view/problems.ts`.

- **Diagrams:** the **Diagram** picker switches between the model's named diagrams. Each shows every object of the layer; the diagram stores positions. With no diagram, positions are computed; the first drag or auto-layout asks for a name and creates the diagram (Cancel discards the move). There is no Remove diagram action yet.
- **Ghost nodes:** a diagram node ref `<modelId>:<objectId>` from another model renders read-only, dotted, with **Open source model** (`goToSource`). They can be moved on this model's diagram.
- **Landscape:** registry models as clusters, holding the objects registry links connect, with the links between them. Read-only.

## Build outputs

- `dist/lib`: the protocol types, view model and components, for the extension and the later `publish` package.
- `dist/webview/webview.{js,css}`: the webview bundle. The VS Code host loads it into its own CSP'd HTML with a `<div id="root">`.

## Harness

`pnpm --filter @stc/canvas dev` serves `index.html`, which renders every model under `examples/` through a fake host and shows the last message the canvas posted.

The same server serves `live.html`: the canvas on an empty model (the one `STC: New Model` writes; `?name=` sets its name) behind a live host. That host is the extension's own `Session` (`packages/vscode/src/session.ts`) over an in-memory document, so batches are applied, version-checked, rejected and re-physicalized exactly as in VS Code. Ctrl+Z outside a text field stands in for VS Code's undo. `window.stcLive` exposes the current text and the message log.

### UI walkthrough

```sh
pnpm --filter @stc/canvas walkthrough --out /tmp/stc-walkthrough
```

Playwright (`playwright-core`, no browser download) drives `live.html` in Chromium through every checkpoint in `walkthrough/steps.json`, building the Lending Starter model with real clicks, typing, shortcuts and mouse drags. It writes `results.json` (`{ id, step, status, observed, screenshot }` per checkpoint; status is `pass`, `fail`, `differs`, `vscode-only` or `unreachable`), one 1280x800 PNG per checkpoint and the final `model.json` to the output directory. A failing checkpoint is recorded and the run continues with the workaround a user would take. It uses `/usr/bin/chromium`; set `STC_CHROMIUM` to another Chromium or Chrome binary. Not run in CI.
