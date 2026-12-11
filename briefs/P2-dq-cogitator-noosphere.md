# Brief P2 — DQ, Cogitator, Noosphere, query, context, MCP

**Goal:** STC provides every primitive the end-to-end loop needs (SPEC §6.5): a DQ artifact that **drives** synthetic data, a scenario-aware Cogitator whose ledger is the answer key, local query, LLM context, Noosphere, and an MCP server. **No orchestration, experts or profiling here**; those live in the Forge plugin (W1) (D40, D41).
**Prerequisite:** P0 complete (P1 not required). **Read first:** docs/SPEC.md §6, §6.5, §7, §9, D37–D41; CLAUDE.md.

## Scope

### 1. DQ artifact (`packages/dq`, pure) — D37
- File: `<model>.dq.json`, sibling to the model, referencing model IDs (registered in `registry.json`). Deterministic serializer and typed ops, same discipline as core.
- **Expectations:** column-level (not null, VVL membership, range, format, uniqueness, `applicableWhen`), row-level (cross-attribute: `maturity_date > start_date`), set-level (referential integrity, row-count bounds, aggregate checks like "sum of allocations = 100%"), temporal (SCD2 non-overlap, no gaps). Each has `id`, `severity`, `description`, `owner`, and `source` (human|agent|generated).
- **Generated baseline:** `stc dq seed` derives expectations from the meta model (VVLs, nullability, min/max, rules), so nothing is typed twice.
- **Scenarios:** named business situations the data must contain, e.g. `scn_matured_loan_with_balance`, `scn_swap_without_notional`, each with: a predicate over model attributes, a **coverage target** (min rows or share), optional dependencies (parent scenario), `expectedBehaviour` (free text from experts, e.g. "accrual is zero"), and `kind`: `valid` | `edge` | `violation`.
- `violation` scenarios describe deliberately bad data; they are only generated with `--include-violations` and every such row is labelled.
- Validation: every predicate and expectation references real IDs and valid VVL codes; scenarios that contradict hard expectations (unsatisfiable) are reported before any generation.

### 2. Cogitator (`packages/cogitator`, pure) — D14, D36, D37
- **Standalone (D36):** depends only on `schema`, `core` and `dq` types; documented input contract in its README.
- `generate(model, registry, dq, { rows, seed, includeViolations })`: satisfies all hard expectations and **meets every scenario's coverage target**, plus the rest of the meta-model hints (distributions, weights, SCD2 history, cross-model FK integrity).
- **Ledger (answer key, Q30 DEFAULT):** for every generated row, records which scenarios it belongs to and which violations it carries. Output alongside the data: `ledger.parquet` + `manifest.json` (seed, model/DQ hashes, engine version, achieved coverage per scenario).
- Coverage shortfall or unsatisfiable scenario → fail with a report naming the scenario and the blocking rule. No silent under-coverage.
- **Baseline questions** (still useful without experts): deterministic templates from metadata and scenarios (counts by VVL, filtered sums, as-of SCD2, per-scenario counts and aggregates, cross-model joins). Each emits `{ id, templateId, params, canonicalQuestion, referenceQuery, expectedAnswer }`; expected answers are computed from the data/ledger, never by an LLM.

### 3. Load and query (CLI layer)
- `stc cogitator --registry --rows N --seed S [--include-violations] --out <dir> [--format parquet|delta|csv]`
- `stc query --data <dir> --sql "…" --json`: read-only DuckDB over the generated files (views registered per object), plus a `ledger` view.
- `stc cogitator answer <questions.json> --data <dir>`: fills `expectedAnswer` for questions that carry a `referenceQuery` or a scenario-based spec (`{ scenario, measure, aggregation, filters }`) — the latter is how Forge (W1) maps expert questions to ground truth without writing the answer SQL itself.
- `stc dq check --data <dir> --json`: runs DQ expectations against the generated (or any) data; reports pass/fail per expectation, and confirms each labelled violation row is caught.
- Loading into Databricks is **not** in scope (plugin concern, Q31 DEFAULT).

### 4. Noosphere (`packages/noosphere`, pure) — D6, D15
- Full `ontology.schema.v1.json`: concepts, properties, relations, terms + synonyms, metrics, rules, joinPaths (may cross models), examples.
- Every assertion: `id`, `source`, `env`, `agent`, `session`, `createdAt` (injected clock), `evidence` ({ question, query, result hash }), `status` (proposed|validated|contested|rejected).
- `seed(model, registry)`; typed ops `addTerm, addSynonym, addRule, addMetric, addJoinPath, addExample, setStatus`.
- `validate(ontology, model, registry, results)`: metadata consistency + oracle check (validated / contested / proposed), using answers from the ledger.

### 5. Context (CLI layer)
- `stc context [--question "…"] [--max-tokens N] --json`: an LLM-ready slice across the registry: relevant objects, attributes, VVLs, DQ expectations and scenarios, Noosphere terms/rules/metrics/joinPaths. Ranking by term/synonym/business-name match; no vector search.

### 6. MCP server (`stc mcp`) — D33
- MCP over stdio on top of the CLI command layer (no duplicated logic). Tools mirror the CLI: `validate, show, context, apply, physicalize, diff, dq_*, cogitator_*, query, noosphere_*`. Resources: model, DQ, Noosphere, registry files.
- Same guarantees: atomic writes, never writes an invalid file, structured errors. The extension registers it for Copilot/Claude Code inside VS Code.

## Acceptance criteria
- [ ] `stc dq seed` on the example registry is deterministic and validates; an unsatisfiable scenario is reported before generation.
- [ ] Same seed + model + DQ → byte-identical data, ledger and manifest.
- [ ] Every scenario in the example DQ meets its coverage target; the manifest reports achieved coverage.
- [ ] `stc dq check` passes on generated data without violations; with `--include-violations`, every labelled violation row is caught by at least one expectation and no unlabelled row fails.
- [ ] Generated data respects every meta-model rule, `applicableWhen`, SCD2 validity and cross-model FK integrity (independent checker test).
- [ ] A scenario-based question spec gets the same expected answer as a hand-written reference query over the ledger.
- [ ] A deliberately wrong Noosphere rule ends `contested`; a correct one ends `validated`.
- [ ] `stc context --question "total loan balance by currency"` returns the loan object, balance attribute, currency VVL, relevant DQ expectations and the join path to reference.
- [ ] Every MCP tool returns the same result as its CLI `--json` equivalent (test per tool).
- [ ] `core`, `dq`, `noosphere`, `cogitator` have no Node APIs and no runtime deps beyond each other (enforced by test).

## Non-goals
Profiler, source-DB connectors, expert personas, question writing by agents, assessment, loop orchestration (all Forge (W1)); loading into Databricks; prod Noosphere runtime and sync-back (D20); Noosphere export formats and compiling DQ to Lakeflow/GE/dbt (P3b / roadmap); vector search; UI for DQ or Noosphere.
