# Brief P3a — DDL, import and merge

**Goal:** models become deployable, existing Databricks schemas can be brought in, and teams can merge model and Noosphere files in Git without pain.
**Prerequisite:** P0 complete (P1 recommended). **Read first:** docs/SPEC.md §3, §5, §5.1, D17, D23, D29; CLAUDE.md.

## Scope

### 1. Compile-target plugin interface (`packages/generators`)
- `interface CompileTarget { id; kind; compile(model, registry, options): Artifact[] }`, pure (D35). Built so future targets (DQ tests, access policies, contracts, pipelines) plug in without core changes. CLI: `stc compile <targetId>` (e.g. `stc compile ddl-databricks <file>`), with `stc generate` as an alias. Target IDs are the only names; there is no `--target` flag. Registered by ID; the CLI discovers built-ins, and later third-party packages.

### 2. Databricks DDL generator (first target)
- Input: the **physical** layer only (never logical).
- Emits Unity Catalog three-part names (catalog/schema configurable), Delta `CREATE TABLE` with types from the type-mapping param, `NOT NULL`, comments from descriptions, `PARTITIONED BY` / `CLUSTER BY` from params, `TBLPROPERTIES`, informational PK/FK constraints, and CHECK constraints derived from VVLs and min/max where enabled.
- Modes: `--mode create` (full) and `--mode alter --from <git-ref|file>`, which uses `core.diff` to emit ALTER statements and **refuses** destructive changes (drop column, type narrowing) unless `--allow-destructive`. Alter output is two files, `alter.expand.sql` and `alter.contract.sql`, with the team's own fill of new `NOT NULL` columns between them, flagged by the switchable `ALTER_NEEDS_BACKFILL` warning (D69).
- One file per table plus an ordered `deploy.sql`, deterministic.

### 3. Import (D29)
- `stc import ddl <file.sql>`: parse Databricks `CREATE TABLE` / `CREATE VIEW` (columns, types, NOT NULL, comments, PK/FK constraints, partitioning, clustering, TBLPROPERTIES).
- `stc import unity-catalog --warehouse <id> --catalog <c> --schema <s>`: read-only queries against `information_schema` via the Databricks SQL Statement API; auth from the standard Databricks CLI profile / env vars. Never writes to the workspace.
- **Imports land as logical objects**, never directly in physical (D23). Physical-only facts (partitioning, properties, type choices, naming) become `physicalization` params and `settings` so that `stc physicalize` regenerates a matching physical layer.
- Comments → descriptions; constraints → keys and relationships; CHECK `IN (...)` lists → proposed VVLs.
- Output: a new model file, or ops merged into an existing one (`--into <model>`), with an import report of anything that couldn't be mapped.

### 4. Semantic merge driver
- `stc merge <base> <ours> <theirs> --path <path> [--layout ours|theirs]`: 3-way merge by ID for model and Noosphere files. `--path` is the file's real repo path (Git's `%P`); `<ours>` is a temp file, so the conflict report and registry discovery use `--path`. After merging it re-physicalizes using the registry; if the merge leaves another model's physical layer stale (D44) it warns rather than rewriting other files.
- Non-overlapping changes merge automatically; layout conflicts auto-resolve per flag (default `ours`); the physical section is **not merged** — it is regenerated after merging the logical layer.
- True conflicts (same field, different values) are written as a conflict report (`<path>.stc-conflicts.json`), and the merge exits non-zero so Git marks the file conflicted. No `<<<<<<<` markers inside JSON.
- `stc init` and `STC: New Model` add the `.gitattributes` lines; docs explain the one-time `git config merge.stc.driver "stc merge %O %A %B --path %P"`.

### 5. Additional physicalization patterns
- `subtype.rollup`, `subtype.split`. `dv2.hub_sat` stays P4.

## Acceptance criteria
- [ ] DDL for the example domain matches golden files and executes cleanly on a Databricks SQL warehouse (manual check, documented) and parses with a Databricks SQL grammar check in CI.
- [ ] `--mode alter` between two example versions emits only the expected ALTERs; a dropped column without `--allow-destructive` exits 1.
- [ ] Merge test matrix (≥ 20 scenarios: parallel adds, rename vs. edit, layout vs. layout, VVL value conflicts, Noosphere parallel assertions) passes; merged files are valid and canonical.
- [ ] Round trip: `stc compile ddl-databricks` → `stc import ddl` → `stc physicalize` → `stc compile ddl-databricks` yields identical DDL for the example domain.
- [ ] Unity Catalog import runs against a recorded fixture of `information_schema` responses in CI (no live workspace needed) and issues only `SELECT` statements.
- [ ] Subtype patterns match golden snapshots.

## Non-goals
Noosphere exports, HTML publish, visual PR diff and the GitHub Action (all P3b); other DDL targets, Liquibase, dbt output, erwin/PowerDesigner/dbt-manifest import, live sync with Unity Catalog, DV2 patterns (P4).
