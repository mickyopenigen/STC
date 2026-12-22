# CLAUDE.md — STC repository conventions

> **Thesis:** the model isn't a diagram; it's the source code for the data platform, and everything else is compiled from it. When in doubt, design features as compile targets of the model.
>
> **Compiler rule (D61):** error only where STC cannot generate a correct, deterministic physical layer; everything else is an overridable default, and modelling opinions are at most switch-off-able warnings. Check every new rule or validator code against it.

You are building **STC (Schema Template Construct)**. `docs/SPEC.md` is the source of truth; `briefs/` holds the phase you are working on. Read both before writing code.

**Current state:** P0 is complete: `packages/schema`, `packages/core` and `packages/cli` (the `stc` binary) build, and `examples/retail-lending` validates clean with a current physical layer. `packages/cli/test/acceptance.test.ts` maps every P0 acceptance criterion to a test against `examples/`. P1 (`packages/vscode`, `packages/canvas`) is built: `packages/vscode/test/acceptance.test.ts` maps every P1 acceptance criterion to a test, and `pnpm --filter @stc/vscode test:integration` runs it in a real VS Code. P3a (`packages/generators`, `stc compile/import/merge`, subtype patterns) is built: the `P3a acceptance criteria` block in `packages/cli/test/acceptance.test.ts` maps every P3a criterion to a test (its header comment says where each is covered), and CI parses every golden `.sql` with `tools/check-ddl.py`. One P3a gap remains: the merge matrix's Noosphere parallel-assertion scenarios (#91) wait for the real ontology kind (#27, P2); they are an `it.todo` until then. Next: P2 (Noosphere/DQ/Cogitator), then #91, then P3b, per the brief order below.

**Brief order:** P0 → P1 → P2 → P3a → P3b. P1 and P2 need only P0; P3a needs P0; P3b needs P2 and P3a. `W1-forge-plugin.md` is Forge, built in a separate repo after P2, not here.

**Spec status labels:** `LOCKED` = Mike decided, build to it. `DEFAULT` = build to it, but flag it if it fights you. `OPEN` / `DEFERRED` = do not build.

## Work tracking (GitHub issues)

Work is tracked as issues on `mickyopenigen/STC`: one milestone and one `epic` issue per phase, with each ticket a sub-issue of its epic. Tickets record their dependencies with GitHub's "blocked by" links. Issues are the handoff point between agents, so read the issue before you start and leave anything the next agent needs on it. All issues are also on the [STC project board](https://github.com/users/mickyopenigen/projects/2) (project #2). When you pick an issue up, set its board Status to "In Progress"; closing the issue moves it to "Done".

1. Only pick up an issue labelled `status:ready`, and prefer the agent named in its `agent:*` label. Assign it, swap the label to `status:in-progress`, then run `gh issue develop <n> --base main --checkout`.
2. Work on that issue's own branch only. Never commit to `main`.
3. Open a PR into `main` whose body says `Closes #<n>`, then swap the label to `status:in-review`. Merge only once CI is green and the Definition of done holds.
4. After the merge, check every issue the merged one blocks. If all of its blockers are now closed, swap it from `status:blocked` to `status:ready`.
5. For a product question, comment on the issue, add `needs:mike` and stop (golden rule 9).

## Golden rules

1. **Work one brief at a time.** Don't build ahead into later phases; don't build anything marked OPEN or DEFERRED in docs/SPEC.md.
2. **Core owns all logic.** `packages/schema`, `packages/core`, `packages/dq`, `packages/noosphere`, `packages/cogitator` and `packages/generators` are pure TypeScript (generators per D35): no `fs`, no `process`, no network, no `Date.now()`/`Math.random()` (inject clock and seeded RNG). I/O lives only in `cli/` and `vscode/`. This keeps a later Rust/WASM port possible (D26).
3. **Only the serializer writes model files.** Every mutation is a typed operation → validate → apply → serialize. Never hand-build JSON output with string concatenation. The CLI and `stc mcp` share one command layer (MCP results equal `--json` output); the VS Code extension calls `core` directly and never shells out to `stc`.
4. **Never write an invalid file.** Validation failure = file untouched, non-zero exit.
5. **Determinism:** same input → byte-identical output. Sorted keys, fixed section order, stable IDs, 2-space indent, trailing newline, LF.
6. **Physical layer is generated** (D23). No code path may let a user or agent edit a physical object directly.
7. **Clean room.** No real bank data, schemas, names, or code/prompts from any prior POC or employer system anywhere in the repo, fixtures, tests or commit messages. Use the fictional retail-lending sample in `examples/`.
8. **The workflow is not the product (D40).** It is the separate **Forge** plugin. No profiler, source-DB connectors, expert personas or loop orchestration in this repo. Build primitives the workflow plugin can call; STC must work without it.
9. **Ask, don't invent.** If the spec doesn't answer a product question, stop and ask Mike. Engineering choices inside a brief are yours; product decisions are not.

## Stack (DEFAULT)

- Node 20+, TypeScript strict, pnpm workspaces monorepo.
- Tests: Vitest. Golden-file snapshot tests for serializer, physicalization, DDL, diff.
- JSON Schema draft 2020-12 in `packages/schema`; validators compiled at build time (Ajv standalone) so `core` has no runtime dependencies.
- CLI: `commander` (or similar) in `packages/cli`; binary name `stc`.
- Canvas: React + `@xyflow/react`, built with Vite, loaded in a VS Code webview.
- Extension: VS Code Custom Text Editor API, `*.model.json`.
- Query engine for oracle answers (CLI layer only): DuckDB Node API.

## Layout

```
packages/schema  packages/core  packages/noosphere  packages/cogitator
packages/dq  packages/generators  packages/cli  packages/vscode  packages/canvas
examples/retail-lending   briefs/   docs/SPEC.md   docs/ARCHITECTURE.md
```

## Core conventions (from P0, used by every later brief)

- **IDs:** `<prefix>_<slug>` with prefixes `obj_`, `att_`, `rel_`, `vvl_`, `dgm_`, `lnk_` (registry links), and generated `tbl_`/`col_` for physical objects (D47); DQ `exp_` (expectation), `scn_` (scenario), `qst_` (baseline question); Noosphere `cpt_` (concept), `prp_` (property), `nrl_` (relation), `trm_` (term), `syn_` (synonym), `mtr_` (metric), `rul_` (rule), `jpt_` (join path), `exm_` (example) (D59). Slug comes from the name at creation and is then **immutable**: renames change `name`, never `id`. Collisions get a numeric suffix. Cross-model refs: `<modelId>:<id>`, resolved via a registry object passed into core.
- **Model file section order:** `$schema`, `formatVersion`, `model`, `settings`, `imports`, `vvls`, `objects`, `relationships`, `physical`, `diagrams`. Layout coordinates snap to a 20-unit integer grid.
- **CLI exit codes:** 0 ok, 1 validation failure, 2 usage error, 3 I/O error. Writes are atomic (temp file + rename) and happen only after validation passes.
- **Validator errors** carry `code`, `severity`, `path` (JSON pointer), `objectId`, `message`. Every error code has a failing fixture and a test.
- **Canvas theming:** colours, borders and fonts come only from the `--stc-*` tokens defined in `packages/canvas/src/theme.css` (which map to `--vscode-*` variables with fallbacks). Never hard-code a colour in a component or another stylesheet; add a token instead. P3b `stc publish` reuses `theme.css` rather than copying it, so the look can change in one place.

## Commands

Node >= 22.12 and pnpm (version pinned in root `package.json` `packageManager`; without a global pnpm use `npx pnpm@<that version>`).

- Install: `pnpm install`
- Everything (the Definition of done): `pnpm -r build && pnpm -r test && pnpm -r lint`
- One package: `pnpm --filter @stc/core test` (likewise `build`, `lint`)
- One test file: `pnpm --filter @stc/core exec vitest run test/golden.test.ts` (add `-t "<name>"` for one test)
- Update golden files deliberately: `STC_UPDATE_GOLDEN=1 pnpm --filter @stc/core exec vitest run <test file>`, then review `git diff` on the `__golden__/` files before committing. CI never sets this.
- Golden helper: `expectGolden(import.meta.url, '<name>', text)` from `tools/golden.ts`; files live in `__golden__/` next to the test and are compared byte-for-byte.
- User guide (`docs/guide/`), after a build: `node tools/guide-reference.mjs` regenerates `reference/`; `STC_UPDATE_GOLDEN=1 pnpm --filter @stc/cli exec vitest run test/guide.test.ts` rewrites the printed command output
- Purity: `packages/{schema,core}` compile with `lib: ES2022, types: []` (no `process`/`Buffer`), and `eslint.config.js` bans `Date.now`, `new Date()`, `Math.random`, `Intl`, `localeCompare`, `toLocale*`, timers and `crypto` in their `src/`.

## Naming

Product and CLI: **STC** / `stc`. Ontology layer: **Noosphere**. Oracle generator: **Cogitator**. Agents are "Servitors" internally only: never in user-facing strings, docs or the Marketplace listing.

## Definition of done (every PR)

- `pnpm -r build && pnpm -r test && pnpm -r lint` green.
- New behaviour has tests; golden files updated deliberately, never blindly.
- CLI commands documented in `packages/cli/README.md` with a `--json` output example.
- No new runtime dependency in `core`, `dq`, `noosphere` or `cogitator` without asking.
