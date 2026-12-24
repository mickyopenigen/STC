# STC (Schema Template Construct) — Working Spec

> **Status:** v1.7 — BUILD-READY: product P0–P3b, Forge plugin W1 (adds competitive-gap items D29–D33; architecture review decisions D43–D57, see `ARCHITECTURE.md`). Phase briefs live in `briefs/`. Build agents work one brief at a time.
> **Names:** **STC** = the product and CLI (`stc`). **Noosphere** = the ontology/context layer. **Cogitator** = the oracle/synthetic data generator. **Servitors** = the agents (internal joke only — never in user-facing text).
> **How to read this:** `LOCKED` = Mike decided. `DEFAULT` = Claude proposed, Mike did not object when it was carried into v1.0 — build to it, but flag it if it fights you. `OPEN` = unresolved; do not build it.
> **Build agents:** anything OPEN or DEFERRED is out of scope. If the spec is ambiguous, stop and ask; do not invent product decisions.

---

## 1. Vision and positioning

> **The model isn't a diagram. It's the source code for the data platform, and everything else is compiled from it.**

STC treats a model as a program: structure, valid value lists, rules, distributions, conditional applicability and semantics are the source, and DDL, semantic layers, tests, policies, contracts and synthetic data are **compile targets**. Competitors draw diagrams and export DDL; STC compiles the platform and **verifies** it (Cogitator oracle) before real data exists.


**Machine-first, human-friendly.** We are building for a world where SQL is written by machines. The product's core is a structured, machine-readable model plus the canonical metadata and semantic context an LLM needs to query data correctly. **Humans need the canvas; machines don't.** The canvas is how people design and review the model; the CLI and the JSON are how agents use it.

Pieces:
- **Model file** (one JSON per model): structure across conceptual/logical/physical layers, with canonical metadata and layout.
- **Meta model:** canonical metadata, including **valid value lists (VVLs)** assigned to columns.
- **Physical layer generated** from logical + physicalization rules. No hand edits.
- **Model registry** linking separate domain models (Customer, Product, …).
- **Ontology** (sibling file): seeded from the model, grown by agents in the **lower environment** using generated business questions answered against an **oracle dataset** (synthetic data generated from the meta model).
- **CLI** for agents, **VS Code canvas** for humans, **Git/GitHub** for versioning.

## 2. Decisions

| # | Decision | Status |
|---|----------|--------|
| D1 | Host: VS Code extension first; other IDEs later | LOCKED |
| D2 | One JSON file per model; source of truth for the model | LOCKED |
| D3 | Conceptual, logical and physical in the same file, told apart by `layers` tags (refined by D46: physical lives only in the generated `physical` section) | LOCKED |
| D3a | `realizes` trace links between objects of different layers | LOCKED |
| D4 | Visual canvas to create and edit tables, columns, relationships | LOCKED |
| D5 | Git/GitHub for versioning and team workflow; no real-time collaboration in v1 | LOCKED |
| D6 | Ontology is the LLM context layer, read and edited by LLMs | LOCKED |
| D6a | Ontology lives in a sibling file `<model>.ontology.json` referencing model IDs | LOCKED |
| D6b | Repo ontology is a seed, grown in lower env, later synced back from prod | LOCKED |
| D7 | CLI ships with the tool and is the only write path for agents | LOCKED |
| D8 | Commercial-grade; monetization decided after the product is built | LOCKED |
| D9 | Successor to schema-forge, new name, no DSL | LOCKED |
| D10 | Mapping scorer and conditional profiler not in base product | LOCKED |
| D11 | v1 scope: canvas editing, validation, semantic diff, CLI, first DDL target (Databricks) | LOCKED |
| D12 | Diagram layout lives in the model file | LOCKED |
| D13 | Canonical metadata structure (meta model) is first-class | LOCKED |
| D14 | Oracle dataset: synthetic data from the meta model gives a "what good looks like" baseline | LOCKED |
| D15 | Ontology quality validated against metadata + oracle, not by per-element human review | LOCKED |
| D16 | Separate models per domain, linked by a model registry file | LOCKED |
| D17 | DDL generation is a separate, pluggable module | LOCKED |
| D19 | **Positioning:** machine-first; the metadata + semantic layer is the wedge; the canvas is the human interface, not the headline | LOCKED |
| D20 | **Build for the lower environment only.** Prod runtime store and sync-back are deferred | LOCKED |
| D21 | (Superseded in part by D40.) The agentic layer ships as a **Claude Code plugin**. Built in TypeScript per D26 (Mike's earlier POC was Python) | LOCKED (split DEFAULT §9) |
| D22 | **Enumerations are valid value lists (VVLs) in the meta model**, assigned to columns, not copied per column. *Wording (#206, #255):* the UI, messages, CLI help and README say **code list**; `vvl` stays in IDs, fields, ops, codes and commands | LOCKED (location: D24) |
| D23 | **Physical is generated from the model. No hand edits** (they cause discrepancies). Physical-only settings are expressed as parameters, not edits | LOCKED |
| D18 | Keep core / extension / generators / plugin separable so licensing can be decided later | DEFAULT |
| D24 | VVLs live in **both** places: shared lists (currency, country…) in a `reference` model imported through the registry; domain-only lists local to their model file | LOCKED |
| D25 | Physical layer is **stored in the repo** (in the model file) and **regenerated by command** (`stc physicalize`) when a modeling change is complete; `--check` guards drift in CI. The editor (D63) and `stc apply`/`stc add` (D73) also regenerate it in the same write as each logical edit | LOCKED |
| D26 | Language: **TypeScript** everywhere for now (option c). `core` and `cogitator` stay **pure** (no Node APIs, no I/O, no globals) so they can be ported to Rust/WASM later if performance demands it | LOCKED |
| D27 | Physical-only params list in §5.1 confirmed; `settings` are model-wide defaults that objects and relationships may override per table (#85) | LOCKED |
| D29 | **Import** pulled forward to P3: Databricks DDL files and Unity Catalog (`information_schema` via a SQL warehouse, read-only). Imports land as **logical** objects with `1:1` physicalization params tuned so the regenerated physical layer matches the source (D23 holds: nothing is imported straight into physical). P3a. erwin/PowerDesigner/dbt-manifest import stay P4 | LOCKED |
| D30 | **Semantic interop:** Noosphere exports Unity Catalog **metric view YAML** and **Apache Ossie** (formerly Open Semantic Interchange, released spec 0.1.x) in P3b, so STC feeds Genie and other tools instead of competing with them. OWL/Turtle stays as a secondary export | LOCKED |
| D31 | **Publish for non-IDE users:** `stc publish` builds a static, read-only HTML site (diagrams, objects, VVLs, Noosphere terms, search) hostable on GitHub Pages or internally. P3b | LOCKED |
| D32 | **Visual PR diff:** `stc diff --format html|markdown` renders a model diff (added/changed/removed, before/after diagram highlights) for PR comments; ships with a GitHub Action. P3b | LOCKED |
| D33 | **MCP server** (`stc mcp`) moved to P2: a thin wrapper exposing the same operations as the CLI, so Copilot/Claude Code/other agents in VS Code get in-editor modeling help. Same rules: typed ops only, never writes invalid files | LOCKED |
| D34 | Still later (P4): Collibra/Atlan connectors, more DDL targets, Liquibase output, erwin/PowerDesigner/dbt import | LOCKED |
| D35 | **Compile targets:** generators are framed and built as compile targets, not "DDL generators". One plugin contract (`compile(model, registry, options) → artifacts[]`) covers DDL, semantic exports, and future targets (DQ tests, access policies, contracts, pipelines). Naming in code and CLI follows: `stc compile <target>`; `stc generate` remains as an alias | LOCKED |
| D36 | **Cogitator stands alone:** usable without the canvas or extension (CLI + library), with a stable input contract, so it can later ship or be licensed separately as an evaluation harness for any NL-to-SQL agent | LOCKED |
| D37 | **DQ comes before synthesis.** DQ expectations are authored from the model + meta store and then **drive Cogitator**: they set what the oracle must satisfy and which scenarios the synthetic data must cover. DQ is part of the core loop (P2), not a late compile target. Compiling DQ to Lakeflow/GE/dbt tests stays a later compile target | LOCKED |
| D38 | **Expert panel:** domain expert agents (e.g. accounting, reporting) assess gaps and define how a product should behave before modeling, and later each produce business questions to test the model | LOCKED (configuration OPEN, Q29) |
| D39 | The end-to-end loop follows Mike's proven workflow (§6.5): profile → rationalize → expert review → model + meta store → DQ → synthesize → load → expert questions → query → assess → improve | LOCKED |
| D40 | **The workflow is not the product.** It ships separately as a **Claude Code workflow plugin** (W1) that orchestrates the loop by calling `stc`. Users edit their **expert panel** there. The **profiler lives in the plugin**, along with source-DB connectivity, so D10 holds for the product. STC must work fully without the plugin | LOCKED |
| D42 | **Forge** is the workflow plugin's name. Profiler in **Python**, built clean-room (new code or existing open-source libraries; nothing ported from prior POCs). Expert panel fully user-defined, each expert with its own knowledge context. **Human in the loop:** every iteration ends in a PR and stops until a human approves | LOCKED |
| D41 | STC's job in the loop is to provide **primitives**: model + meta store, DQ artifact, scenario-driven Cogitator with a ground-truth ledger, query, context, Noosphere, diff, ops. Orchestration, experts, profiling and judgement live in the plugin | LOCKED |
| D43 | **FK attributes are derived by default.** Physicalization creates FK columns from relationships, named by the naming standard, with names pinnable via relationship `physicalization` params. *Amended (#84):* a logical attribute on the object that holds the FK may instead be declared as one FK column of a local relationship (`fkOf { relationship, attr? }`); it supplies that column's name and type (which must equal the referenced key's), no duplicate column is generated, and the table equals the pinned form. Import maps FK columns back to relationships with pinned names; *amended (#129):* it emits `fkOf` attributes only for FK columns that are part of the primary key, `CLUSTER BY` or `PARTITIONED BY` (so they keep the key role and clustering), and keeps the pinned-relationship form everywhere else (*amended by D75:* also for shared columns and mixed nullability). Additive: model `formatVersion` 1.3 (D56) | LOCKED |
| D44 | **Cross-model links are physicalized.** Registry links carry `physicalization { owner, pattern, … }`; the owner model's physical layer gets the bridge table or FK columns. Physicalization therefore takes the registry view; drift checks run across the registry; `stc physicalize --registry` regenerates every affected model | LOCKED |
| D45 | **One target per model in v1.** `settings.targets` is an array with at most one entry; multi-target is designed in P4 | LOCKED |
| D46 | **`objects[].layers` ⊆ {conceptual, logical}.** Physical exists only in the generated `physical` section (D23) | LOCKED |
| D47 | **ID prefixes** add `tbl_` (physical tables), `col_` (physical columns) and `lnk_` (registry links). Physical IDs derive from immutable logical IDs: `tbl_<logical-or-rel-or-link-slug>`, `col_<table-slug>__<att-slug or role>` | LOCKED |
| D48 | **Naming standard governs physical names only**, as a structured setting: `{ case, maxLength, abbreviations, reservedWords, tablePrefix, tableSuffix }`. Logical names are free text | LOCKED |
| D49 | **Closed `logicalType` set in v1:** string(length?), integer, bigint, decimal(p,s), boolean, date, timestamp, timestamp_tz, binary, uuid. Additions are minor format versions | LOCKED |
| D50 | **VVL values keep author order** (order can be meaningful, e.g. ordinal grades); reorders are ops and show in diffs | LOCKED |
| D51 | **Rules and conditions are a structured JSON expression tree** (`Expr`): `applicableWhen`, cross-attribute rules, derivations and DQ predicates. No SQL strings in model files | LOCKED |
| D52 | **The canvas autosaves after each op batch**, so CLI/MCP writes rarely collide with unsaved canvas edits; undo stays on VS Code's stack | LOCKED |
| D53 | **Distribution (interim):** `$schema` uses the placeholder host `https://schemas.stc.invalid/`; packages are private `@stc/*` until a public name is chosen before release; the VS Code extension bundles the CLI and registers `stc mcp` itself (per-platform builds) | LOCKED |
| D54 | **`packages/publish`** is added in P3b for `stc publish` (renders canvas components statically); markdown/JSON diff renderers stay in `generators` | LOCKED |
| D55 | **`generatedBy.engineVersion` mismatch alone is a warning**, not drift; CI fails only when generated content differs | LOCKED |
| D56 | **Format versioning:** additive optional fields bump the minor `formatVersion` (1.x readers accept them); breaking changes bump the major and require a `migrate` step on load | LOCKED |
| D57 | **CLI additions:** `stc apply --dry-run`, `stc schema <name>` (also an MCP resource), and a `FMT_NOT_CANONICAL` warning in `stc validate` (error with `--strict`) | LOCKED |
| D58 | **Relationships and registry links carry optionality** as well as cardinality: optional booleans `fromOptional` (a `from` need not relate to any `to`; circle on the `to` end) and `toOptional` (a `to` need not relate to any `from`; circle on the `from` end). Absent means unspecified, not mandatory. `toOptional: false` makes the derived FK columns `NOT NULL`; `true` or absent leaves them nullable; bridge FK columns stay `NOT NULL`. Additive: model and registry `formatVersion` 1.1 (D56) | LOCKED |
| D59 | **DQ and Noosphere ID prefixes.** DQ: `exp_` expectation, `scn_` scenario, `qst_` baseline question. Noosphere: `cpt_` concept, `prp_` property, `nrl_` relation, `trm_` term, `syn_` synonym, `mtr_` metric, `rul_` rule, `jpt_` join path, `exm_` example. Same `<prefix>_<slug>` rules as D47 (slug immutable, numeric suffix on collision) | LOCKED |
| D60 | **Registry `models[].dq`** is the optional relative path of the model's DQ artifact `<model>.dq.json` (D37). Additive: registry `formatVersion` 1.2 (D56) | LOCKED |
| D61 | **STC is a model compiler**: the model is the source code and everything else is compiled from it (physical stays generated, D23). It errors only when it cannot generate a correct, deterministic physical layer: broken references, unmapped types, a relationship with no way to be realized, unsafe changes. Everything else is a default, overridable per object or relationship; any modelling opinion is at most a warning, which settings can switch off. Every new rule and validator code is checked against this | LOCKED |
| D62 | **Relationship physicalization patterns are override-only** (Mike, 2026-12-15). A relationship or registry link without `physicalization.pattern` physicalizes as `bridge` when M:N and as FK columns otherwise; an explicit pattern wins, and one that cannot carry the cardinality (`fk` on M:N) is `PHYS_PARAM_INVALID`. Physical stays generated (D23). Registry link `pattern` becomes optional: registry `formatVersion` 1.3 (D56) | LOCKED |
| D63 | **The VS Code editor re-physicalizes automatically** after every canvas op batch that changes the logical model (clarifies D25 for the editor): the regenerated `physical` section goes into the same edit as the logical change, so one undo reverts both. Diagram/layout-only batches skip it. If physicalization refuses, the logical edit still applies and the diagnostic shows (drift never blocks apply). `stc apply`/MCP follow the same rule since D73; `stc physicalize --check` still guards CI | LOCKED |
| D64 | **Opinion rules are warnings; warnings are switchable** (#86). Warnings: `realizes` between other layer pairs than logical → conceptual (`REALIZES_LAYER_INVALID`; a realizes cycle stays an error, `REALIZES_CYCLE`), a pinned name that breaks only the naming case (`NAMING_STYLE`; duplicates, reserved words and `maxLength` stay `NAMING_VIOLATION` errors), a param the chosen pattern does not use (`PHYS_PARAM_IGNORED`, including the #85 overrides `scd2` off pattern scd2, `surrogateKey` on a split subtype and `auditColumns` off a bridge), `scd2` with surrogate-key strategy `none` (`SCD2_NO_SURROGATE`: keyed by business key + valid-from; an error without a business key). An FK to an object without key attributes references its surrogate key; an error only when there is none. An FK that references an scd2 table by its business key (no surrogate key, or `fkReferences: businessKey`) is a warning (`SCD2_FK_BUSINESS_KEY`, Mike 2026-12-17): the key repeats across versions, so the surrogate key is the correct fix, but a business-key join works when both tables apply the bi-temporal (valid-from/valid-to) filters. `settings.diagnostics` `{ "<CODE>": "off" \| "warning" \| "error" }` re-levels warning-class codes only; error-class codes cannot be changed. Additive: model `formatVersion` 1.5 (D56) | LOCKED |
| D65 | **Diagrams place physical tables** (#82, Mike 2026-12-17). A diagram node `ref` may be a local `tbl_` ID as well as an object ref, so physical tables can be rearranged on the canvas; tbl_ IDs are stable (D47), so positions survive re-physicalization. Moving a table is presentation only and never edits the `physical` section (D23). `setLayout`/`addDiagram` refuse a table that does not exist (`OP_TARGET_NOT_FOUND`), except a node the diagram already holds; validation ignores a table node whose table no longer exists, and the canvas drops it on the next layout save. Additive: model `formatVersion` 1.6 (D56) | LOCKED |
| D66 | **Diagrams are subject areas defined by object tags** (#108, Mike 2026-12-17). Objects carry free-form `tags` (objects only, not attributes or relationships); a diagram's `tags` filter shows the local objects carrying **any** of its tags, and an absent or empty filter shows every object (the "all" view). Membership comes from tags only: there is no per-diagram include or exclude list. Positions stay in `diagram.nodes` (D12, D65): the canvas auto-places a shown object without a node and drops nodes of objects that are no longer shown on the next layout save. A diagram shows the tables realizing its shown objects, bridge and registry-link tables whose local ends are all shown, and the relationships with both ends shown; a relationship with one end shown is drawn as a stub (`diagramView` in `@stc/core/query`). `settings.tags` optionally declares the tag vocabulary; an object tag outside it is `TAG_UNDECLARED`, a warning switchable through `settings.diagnostics` (D61, D64). Tags are sets: core stores them sorted. Tags never change the physical layer. Possible later uses, not built: tag-filtered `stc compile` and `stc publish`. Additive: model `formatVersion` 1.11 (D56; the 1.7 reserved for this went unused) | LOCKED |
| D67 | **One key concept: the primary-key attributes are the business key** (#120, Mike 2026-12-18). An object's key is its attributes with `keyRole: "primary"`, its business (natural) key; object `businessKey` is removed. Physical behaviour is unchanged: with a surrogate-key strategy the surrogate is the physical primary key and the key attributes stay as columns; without one the key attributes are the primary key; scd2 without a surrogate is keyed by them plus valid-from; `fkReferences: businessKey` references the key attributes. `SCD2_FK_BUSINESS_KEY` keeps its code. Older files upgrade on load: an object without primary-key attributes gets `keyRole: "primary"` on each `businessKey` attribute (an unset `nullable` is pinned to `true`, so the physical layer does not change); a `businessKey` equal to the primary-key attributes is dropped; any other `businessKey` (a different set, or an attribute the object lacks) is `BUSINESS_KEY_CONFLICT`, an error, rather than a guess. The serializer writes the new form. Model `formatVersion` 1.8 (D56; 1.7 is reserved for #108) | LOCKED |
| D68 | **History is a modifier, not a pattern** (#148, Mike 2026-12-21). History is a named type (#160, Mike 2026-12-21: no one wants to lose control over what type of history they track): `physicalization.history` is a string enum, `scd2` only today, and each type's settings live under its name (`params.<type>`, `settings.<type>`), so a new type adds an enum value, its params/settings and its pattern logic. `history: "scd2"` keeps one row per version (valid-from/valid-to/is-current, named by `params.scd2`, else `settings.scd2`); it combines with `1:1`, `subtype.rollup` and `subtype.split`, and `scd2` is no longer a pattern. Omitted means no history. `params.scd2` without `history: "scd2"` is `PHYS_PARAM_IGNORED`, and messages name the type ("history (scd2)"). `SCD2_NO_SURROGATE` and `SCD2_FK_BUSINESS_KEY` keep their codes and apply to any table with history. **An FK to a kind with history references the kind's own surrogate key**, the same rule as any versioned table; `fkReferences: businessKey` still works per relationship and still warns with `SCD2_FK_BUSINESS_KEY`. With `subtype.split` the supertype table and each kind table version independently, each with its own surrogate key per version and its own valid-from/valid-to/is-current. With `subtype.rollup` history applies to the one shared table and the supertype's setting decides: `history` on a rolled-up kind is ignored (`PHYS_PARAM_IGNORED`). A kind under a subtype pattern may carry history only when its supertype uses split. Under split a kind table links to its supertype by the supertype's business key when the supertype keeps history (its surrogate key names one version), else by its primary key as before (#155); a supertype with history and no business key is then `PHYS_PARAM_INVALID` (D61: nothing stable to link by). Older files upgrade on load: `pattern: "scd2"` becomes `pattern: "1:1"` plus `history: "scd2"`, keeping `params.scd2`; an early 1.9 boolean `history: true` becomes `"scd2"` and `history: false` is dropped (booleans are read, never written); and a rewritten file says `formatVersion` 1.9; the physical layer is byte-identical (its tables keep `generatedBy.pattern: "scd2"`). The serializer writes the new form. Model `formatVersion` 1.9 (D56; 1.7 stays reserved for #108) | LOCKED |
| D69 | **Alter is expand/contract in two files; the fill is engineering's** (#166, Mike 2026-12-21). `--mode alter` always writes `alter.expand.sql` and `alter.contract.sql` (the contract file may hold only its header). Expand runs on a populated table and never tightens or drops a column: first the table properties the changes need (D83), then renames, dropped FKs, new columns (always nullable: Delta rejects `NOT NULL` in `ADD COLUMN`, and existing rows read a new column as NULL), type widening, `DROP NOT NULL`, comments, clustering, table properties, new tables. The team then fills the new columns with its own `UPDATE`/`MERGE`, because the fill can carry business rules: **STC never generates data DML**. Contract, in order: `SET NOT NULL` on the new columns, then on existing columns that become `NOT NULL`, dropped and re-added constraints (primary-key swaps, CHECKs), destructive drops (still only with `--allow-destructive`), new FKs. The existing `DDL_DESTRUCTIVE_CHANGE` refusals are unchanged. Alter mode warns `ALTER_NEEDS_BACKFILL` with everything the team must do to the data, and the header of `alter.contract.sql` repeats it (#306): every column or new table that takes over from something the contract file drops, and what it replaces, whether or not it may be empty; new `NOT NULL` columns; existing columns that become `NOT NULL`; and tables that are dropped and recreated, whose rows are saved first and loaded afterwards (in `--json`, `details.replacements`, `columns`, `tightened` and `recreated`). A dropped column that nothing takes over from is named only by `DDL_DESTRUCTIVE_CHANGE`. `settings.diagnostics` (D64) can set the warning to `off` or `error` and changes only the diagnostic, never the SQL or its header (D61: the contract file can fail on empty values or drop data that was not copied, so the list must be complete; the fill is a to-do) | LOCKED |
| D70 | **Kinds of kinds: the root decides for its whole tree** (#165, Mike 2026-12-22). A kind may itself have kinds (Party → Organization → Company/Trust/Charity); supertype chains of any depth are physicalized (loops stay `SUPERTYPE_INVALID`). The **root** (the topmost supertype) chooses `subtype.rollup` or `subtype.split` for every level; a kind below it, at any level, may only use `1:1` (to carry params), and a kind that sets `subtype.*` is `PHYS_PARAM_INVALID` naming the root, with a fix that resets it to `1:1`. This holds even when the root has no subtype pattern: mixed storage (a middle kind storing its own kinds differently from the root) is out of scope, and when the root is set to `1:1` every object keeps its own table (a root with no pattern uses `subtype.split`, D78). **Rollup:** one table holds every level's columns (all nullable), in tree order: depth first, pre-order, siblings by ID, so a middle kind's columns come right before its own kinds' (with one level, this is the order by ID as before). A row may stop at a middle level: the discriminator's valid values are every non-root kind slug in the tree, and the rows of a kind `K` are those whose discriminator is `K` or any kind below `K` (an Organization rule, expectation or metric applies where `party_type IN ('organization','company','trust','charity')`). Whether a middle kind is abstract is a modelling opinion (D61), at most a later switchable warning. History on any non-root level is `PHYS_PARAM_IGNORED` (D68). **Split:** one table per object, each linked by FK to its **direct parent's** table (`company → organization → party`), so the database refuses a Company without its Organization. Every level carries the same entity key, minted by the root (its primary key, or its business key when the root keeps history) and passed down unchanged, so a query may join `company` straight to `party`. Each level versions on its own (D68); a kind links to a parent with history by that entity key, not the parent's per-version surrogate key, so `ddl-databricks` omits that SQL `FOREIGN KEY` with its usual note (#101) while `physical[].foreignKeys` keeps the link for query and DQ. Only a root that keeps history without a business key is `PHYS_PARAM_INVALID` (nothing stable to pass down); a middle kind with history under a root without history is valid. Relationships into a middle kind land on (or reference) that kind's table under split, and the root's table under rollup. In DQ, a kind's business key and history follow the root it is rolled up into. Alter mode: moving an object into a tree, or changing the root's pattern, drops and recreates tables and stays destructive (D69, `--allow-destructive`). No schema change: model `formatVersion` unchanged | LOCKED |
| D71 | **Objects can pin their table name** (#128, Mike 2026-12-21). An object's `physicalization.params.tableName` names its table in place of the one derived from the object name, mirroring a bridge relationship's `params.tableName`; the `tbl_` ID stays the one derived from the object ID (D47), so renaming a table through the pin is a rename, not a drop and create, in diff, merge and alter mode. It applies to every table an object gets (`1:1`, the root of a subtype pattern, a kind's own table under `subtype.split`); on a kind rolled up into its root's table it is `PHYS_PARAM_IGNORED`. A pinned name is checked against the naming standard like any pinned name, and two tables with the same physical name stay a `NAMING_VIOLATION` error (D61: the physical layer would not be deterministic). `stc import` pins `tableName` when the name it derives from the imported object differs from the source table's. Additive: model `formatVersion` 1.10 (D56) | LOCKED |
| D72 | **`addObject` takes inline attributes and physicalization** (#195, Mike 2026-12-21). `addObject` accepts optional `attributes` (`{ id?, name, logicalType, fields? }[]`) and `physicalization`, so one op creates a whole object. Omitted `att_` IDs are assigned in array order against the IDs in the model plus earlier ones in the same array (deterministic `_2` suffixes) and appear in the applied ops; an explicit ID already taken there is `OP_ID_TAKEN`. The physicalization passes the same shape check as `setPhysicalization`. The inverse stays one `removeObject` (one undo step); `removeObject`'s own inverse still emits `addObject` + `addAttribute` + `setPhysicalization`. An op-vocabulary change, not a file format change: model `formatVersion` unchanged | LOCKED |
| D73 | **`stc apply` and `stc add` re-physicalize by default** (#198, Mike 2026-12-21; amends D63 and D25). On a model file, a batch that changes the logical model regenerates `physical` in the same atomic write, with the same layout-only skip as the editor (diagram ops, tag-only `updateObject`), using the registry the command already discovers for owned cross-model links. `--no-physicalize` opts out. If the logical edit is valid but physicalization refuses, the logical edit is written, the previous `physical` section is kept, the refusal comes back as warnings with `data.physicalized: false`, and the command exits 0 (as on the canvas); `stc validate` and `stc physicalize --check` still catch the drift. `--dry-run` reports the physical changes (`data.physicalChanges`) without writing. The editor and the CLI share one core workflow (`applyModelText`) | LOCKED |
| D74 | **Catalog, schema and CHECK constraints are model settings; checks default on** (#213, Mike 2026-12-22; amends D69). `settings.ddl { catalog?, schema?, checks? }` says where the model's tables go and whether value lists and min/max become CHECK constraints, so the CLI and VS Code compile the same DDL. Precedence: CLI flag (`--catalog`, `--schema`, `--checks`/`--no-checks`), then the model setting, then the default (`main`, the model ID, on). A cross-model FK uses the other model's own settings; `--catalog` covers every table, `--schema` only this model's. The setting changes through the `updateSettings` op and never re-physicalizes. A CHECK on a nullable column starts `col IS NULL OR`, because Delta rejects a row whose CHECK is NULL. `deploy.sql` lists in its header the model rules it does not enforce (unique, text patterns, conditional attributes, object rules, empty value lists, and value lists and min/max when checks are off), only when there are any. **Alter mode:** Delta refuses to rename, retype or drop a column that a CHECK names, so changed CHECKs are dropped first in `alter.expand.sql` and added in `alter.contract.sql` after every column change, before new FKs; an `ADD CONSTRAINT` fails when existing rows break the rule, and STC says so in the file rather than fixing data. A `--from` version older than 1.12 without the setting or a flag does not say whether its CHECKs are deployed, so all are dropped with `IF EXISTS` and added again, until the setting is saved. A changed catalog or schema would drop and recreate the tables, so it is `DDL_DESTRUCTIVE_CHANGE`; `--catalog`/`--schema` apply to both versions and alter in place. `stc import` saves the source's catalog and schema when they differ from the defaults. Additive: model `formatVersion` 1.12 (D56); older files keep working and are not rewritten | LOCKED |
| D75 | **Identifying links and composite foreign keys** (#217, Mike 2026-12-22; amends D43). *Decided:* a relationship can be marked identifying (its FK is part of the child's key); a relationship to a composite primary key generates one composite FK over the whole key; and when two links would create the same column it is shared if it is the same parent key, otherwise named from the role, as an overridable default. *Built (engineering detail, DEFAULT):* **identifying is derived, not stored**: a relationship is identifying when every FK column it generates realizes a primary-key attribute of the child, declared with `fkOf`, one attribute per parent key column. `fkOf.attr` names the **direct parent's** key attribute, even when that attribute is itself inherited, so a chain (Loan → Instalment → Charge) resolves hop by hop; under a subtype pattern it names the root's key attribute (D70), which the parent kind is keyed by. A declared FK column keeps `realizes` alongside role `foreignKey`, and the result does not depend on relationship order. A self-reference may share part of the key: an attribute whose `fkOf` names itself (Employee keyed by org and number, its manager link reusing the org) is accepted silently. A key inherited in a loop through several attributes still generates a correct, deterministic physical layer, so it is a warning (`FK_ATTRIBUTE_LOOP`, D61) that `settings.diagnostics` can switch off. **Shared and link-named columns:** FK columns that would get the same name on one table become one column when they trace back through `fkOf` to the same original key, have the same type and reference different parents (Payment → Loan and Payment → Instalment, whose key holds the loan); it is `NOT NULL` if either link requires it. Otherwise, and always for two links to the same parent, each generated column is named from its link plus the key column (`refinances_loan_id`, falling back to the link's ID slug when two links also share a name). If any two of three or more cannot share, no generated one does. *Amended (#267, Mike 2026-12-22):* the FK columns of an object linked to itself are always named from the link (`refinances_loan_id`), since the plain name is the row's own key's; that covers every column of a composite key, also a part inherited from another parent, unless an `fkOf` attribute or a pin says otherwise. *Amended (#284, Mike 2026-12-22):* the same holds for a link between two objects of one tree of kinds (an object and its own kind in either direction, at any level, or two kinds of one parent) for each column whose plain name is that of the table's own key; a column that does not clash keeps its plain name. No quick fix offers the row's own key as the foreign key of a self link or a link within the tree. A kind stored in its own table counts as its root, since both hold one row's key. Link tables follow the same rules, but name from the ends (`from_`/`to_` for an object linked to itself, else the object names). Declared (`fkOf`) and pinned names always stay, so a pin splits a shared column, or makes two links share one even for the same parent; it is a `NAMING_VIOLATION` when that makes two identical FKs or joins different keys. A generated FK column named like a plain attribute also stays one, with a fix that declares the attribute as that FK, since STC cannot tell whether they mean the same. No diagnostic for sharing or link-naming; the relationship's Keys section shows it. FK column IDs come from the original key, so a shared column keeps its ID whichever of its links exist; a link-named column's ID comes from the link's ID, so renaming the link renames the column. Because two same-parent links rename both columns, `--mode alter` refuses until the deployed column's name is pinned, rather than guess which link its data belongs to; it also recognises an unchanged FK column (same name, same link) whose generated ID moved. **Import:** an FK to a key that contains an FK becomes a relationship like any other. A column that several FKs share becomes an attribute declaring `fkOf` on one relationship, and the others pin its name; so does a `NOT NULL` column next to a nullable one in the same FK, without a pin. An FK is reported lost only when it shares a column with an FK that leads to a different key, or when the key types differ; keys that form a loop are imported, with the warning. **One-step gesture:** `setIdentifying` in core returns one batch of ordinary ops, used by the relationship's "Part of <child>'s key" box on the canvas and by `stc add rel --identifying` / `stc set <rel> identifying=true|false`. On: every FK column gets a primary-key attribute of the child (a declared one is reused, column names stay), and links further down that were already part of their child's key take the longer key. Off only unsets the key role: the attributes and the FK stay. It is refused, with the reason, where the child cannot inherit a key (a many-to-many link, a link to itself, a key that would come from itself). **A parent that keeps history** (Mike, 2026-12-22): an identifying link to it references its business key, whether or not the child keeps history, because a surrogate key names one version. The gesture sets `fkReferences: businessKey` for that, and off leaves it. So does turning history on for a parent already linked that way, or making it a kind of an object that keeps history (#296, `keepIdentifying` in core), on the canvas and in `stc set`; `stc apply` reports it with a fix. A parent without history keeps its surrogate reference; a parent with history but no business key is refused. For such a link `SCD2_FK_BUSINESS_KEY` explains the join (match on the key and pick the current version or the one valid on a date; when both keep history, filter both to the same point in time) and never advises the surrogate key. No `formatVersion` change | LOCKED (the decision); DEFAULT (the detail) |
| D76 | **Pinned names can follow the logical name again** (#212, Mike 2026-12-22). Import keeps pinning by default. Renaming an object or attribute on the canvas whose table or column name is pinned asks each time whether to rename it too, and says what that means for a deployed table; both changes are one batch and one undo. One action (a VS Code command, also a quick fix on `NAMING_STYLE`) removes every pinned table, column, FK column and link table name in a model; other overrides such as `physicalType` stay. The `NAMING_STYLE` fixes offer following the logical name first, then pinning a conforming one. A generated name that is already used or not allowed is reported, never written: a single rename or fix is refused as a whole, and the whole-model action keeps just those pins and lists them. Core's `unpinNames` returns ordinary ops. Pins on registry links live in `registry.json` and are out of scope | LOCKED |
| D77 | **A subtype pattern without kinds is a warning, stored as 1:1** (#234, Mike 2026-12-22). A root object with `subtype.rollup` or `subtype.split` that no logical object names as supertype (for example after its last kind was deleted, or lost its Logical layer) gets its ordinary `1:1` table and one `PHYS_PARAM_IGNORED` warning, not an error: STC can generate a correct table there (D61). Its history and the params valid for `1:1` still apply; `discriminatorColumn` is ignored under the same warning. The table's `generatedBy.pattern` says what was generated (`1:1`, or `scd2` with history, D68), so the quick fix, which writes that `1:1` physicalization, changes no table. A kind that sets its own `subtype.*` stays `PHYS_PARAM_INVALID` (D70) | LOCKED |
| D78 | **Kinds are stored as a table per kind by default, and a table needs a column** (#268, Mike 2026-12-22; amends D70). A root object that has logical kinds and no `physicalization.pattern` is generated as `subtype.split`, for its whole tree. The engine applies the default (`patternOf` in core), so the canvas, CLI and import agree and nothing has to be written to the model; an object without kinds still defaults to `1:1`. An explicit pattern always wins: `1:1` on a root that has kinds keeps separate, unlinked tables. A physicalization needs a pattern to hold a param or history, so whatever writes one only for that (a kept name, Keep history, a key column) writes the pattern in effect, never `1:1` over the default; and since a `1:1` written before the root had kinds may be no choice at all, naming the root's first kind on the canvas or with `stc set <kind> supertype=<id>` turns it into `subtype.split` (`kindEffect` in core, shared by both), keeping its params and history. `stc apply` takes ops as written. Like an explicit split, the default needs a key on the root (`PHYS_PARAM_INVALID`, D61: nothing to link the kinds by). An existing model with kinds and no pattern gets different tables and reports `PHYSICAL_DRIFT` until it is physicalized. **`TABLE_NO_COLUMNS`:** an object that would still get a table without columns (no attributes, foreign keys, surrogate key or audit columns) is an error at validate and compile, because no database can create that table. It is a generation error like the others, so editing goes on: `stc apply`/`stc add` and the canvas save the change, keep the previous `physical` section and report it as a warning (D73); the canvas's Problems drawer does not open itself for it, since every new object starts without attributes. Conceptual-only objects get no table and are not affected. No schema change: model `formatVersion` unchanged | LOCKED |
| D79 | **A rename says when it renames a table or column too** (#270, Mike 2026-12-22; extends D76). Import keeps pinning only names that differ from the generated ones. Any rename whose unpinned table or column name would change reports old name → new name, imported model or not, and offers to keep the old name, which adds the pin. *Built (engineering detail, DEFAULT):* core's `renameEffect` works out the list for the canvas and the CLI by comparing generated names by ID, limited to what is in the stored `physical`; it includes the surrogate key column and foreign key columns in other tables. Keeping pins every one of them, so a kept rename changes no physical name. Canvas: the D76 prompt, focused on Keep, one batch and one undo; placeholder names ("New object", "New attribute") do not ask. CLI: `stc rename` reports it (`data.renamed`) and `--keep-physical` keeps the names; no interactive prompt. No format change | LOCKED |
| D80 | **The load fills the surrogate key** (#269, Mike 2026-12-22). STC creates the surrogate key column; the team's own load fills it. The DDL stays a plain `BIGINT` (`identity`) or `STRING` (`uuid`), with no `GENERATED ALWAYS AS IDENTITY` and no default. The stored values `identity`, `uuid` and `none` stay, so no format change; the canvas calls them **Number**, **UUID** and **None**, and no label, help, schema description, problem text or guide page may suggest that STC or the database generates the value | LOCKED |
| D81 | **A Hash kind of surrogate key** (#278, Mike 2026-12-22; extends D80). `hash` joins `identity`, `uuid` and `none` as a surrogate-key strategy, per object and in `settings.surrogateKey`: a `STRING NOT NULL` column, named like the others, that the load fills; the canvas calls it **Hash**. Its type is the one for `string`, so foreign keys and kinds take that type. STC generates no hashing code and has no setting for the algorithm, length or input columns. Help and guide say that on a table with history the hash must cover the business key plus the version start, or versions share a key. Additive: model `formatVersion` 1.13 (D56) | LOCKED |
| D82 | **Imported tables follow clean names from the command line, in bulk** (#298, Mike 2026-12-23; extends D76, D79). *Decided:* one command lets pinned names follow the model again, for the whole model or named elements, keeping every other table setting; the same choice at import; many renames as one all-or-nothing batch from a file, with the choice to carry them through to tables and columns; help with worked examples; warnings with one cause read as one. Imports and `stc rename` still keep old names unless asked. *Engineering:* `stc unpin <file> [names...]` keeps and reports a pin whose generated name would clash or would split a column that foreign keys share. `stc import … --unpin` drops only the pins that import made. `stc rename --map` reads `old,new` per line (comma, semicolon or tab); every old name is read against the model before the batch, so order does not matter and names can be swapped; a declared foreign key attribute (`fkOf`) with its key's old name follows the key, and with `--physical` so do pinned foreign key columns. More than three warnings of one code in a file print as one item; `--json` lists each. No format change | LOCKED |
| D83 | **Alter scripts turn on the table settings a change needs** (#293, Mike 2026-12-23; amends D69). *Decided:* on a default Databricks table Delta refuses to rename, drop or retype a column, or to add a `TIMESTAMP_NTZ` one (seen on a workspace), so `alter.expand.sql` sets the properties first, only on the tables whose change needs them: `delta.columnMapping.mode` = `name` for a rename, a drop and a re-created column, `delta.enableTypeWidening` = `true` for a widening, `delta.feature.timestampNtz` = `supported` for the first `TIMESTAMP_NTZ` column of an existing table. The accepted catch: older readers may no longer be able to read those tables; the script and the guide say so. *Engineering:* one `SET TBLPROPERTIES` per table, before every other statement in the file, so that a table that refuses it still has its keys; also when only `alter.contract.sql` needs it. Tables created or recreated in the same script get none. A property the model already had with a value that works is not set again (`id` column mapping renames and drops too), and one the change needs is not unset when the model stops naming it. The settings are not written to the model, so a later alter that needs one sets it again, which does no harm. A model that sets such a property to a value that rules the change out (column mapping `none`, type widening `false`) is `PHYS_PARAM_INVALID` and nothing is written, also with `--allow-destructive` (D61: no script can work, and STC does not overwrite the model's choice), and so is column mapping newly set to `id`, or changed from `id` to `name`, on an existing table, whether or not a change needs mapping, because Databricks refuses both switches. No format change | LOCKED |
| D84 | **A table without a primary key is a warning, and each kind of key has its own icon** (#297, Mike 2026-12-23). *Decided:* a table that ends up with no primary key gets a switchable warning (D61, D64) with a fix, and primary and foreign keys have different icons with a text label. *Built (engineering detail, DEFAULT):* `TABLE_NO_PRIMARY_KEY`, one per table, on the object the table comes from; for a table shared by all kinds that is the parent. It is left out where another problem already reports the missing key or the table has no columns. The surrogate key and a link table's own key count as primary keys; an alternate key and a foreign key do not. The fixes are typed ops: make the object's only alternate key primary (offered when there is exactly one alternate key attribute and it is not marked optional), or add a surrogate key of the model's kind, else `identity`. On the canvas a primary key is a key, an alternate key a ringed 1 and a foreign key an arrow, on both the logical and physical layers; an attribute or column that is both primary and foreign shows both. No format change. | LOCKED |
| D28 | Names: STC (product, CLI `stc`), Noosphere (ontology layer), Cogitator (oracle generator), Servitors (agents, internal only). Trademark check before any commercial release | LOCKED |

## 3. Architecture (DEFAULT)

```
packages/
  schema/        # JSON Schemas: model, meta model/VVL, ontology, registry — the contracts
  core/          # pure TS, no runtime deps beyond @stc/schema: graph, ops, validation, physicalization engine, semantic diff/merge, registry resolution
  generators/    # compile targets (D35): ddl-databricks first; ontology exports (TTL, JSON-LD)
  cogitator/     # deterministic synthetic oracle data from the meta model (§9)
  noosphere/     # ontology model, seed, ops, validation, exports
  dq/            # DQ artifact: expectations + scenarios (D37)
  cli/           # `stc` — thin Node wrapper; JSON in/out
  vscode/        # Custom Text Editor provider + webview host
  canvas/        # webview UI (React + React Flow or similar)
  publish/       # P3b: static site for `stc publish` (D54)
# Forge — the workflow plugin (profiler, expert panel, loop) — lives in its own repo (D40, D42, brief W1)
```

Rules:
- Core owns all logic. Canvas, CLI and plugin call core (the plugin through the CLI). Only core's serializer writes files.
- Typed op → validate → apply → serialize. Undo/redo, CLI parity, agent safety.
- Deterministic serialization: stable IDs, sorted keys, fixed section order, one property per line.
- Custom Text Editor API: `*.model.json` opens as a canvas; text and canvas stay in sync through the VS Code document.
- Compile-target plugin interface (D35): `compile(model, registry, options) → artifacts[]`, pure functions.

## 4. Repository layout (DEFAULT)

```
models/
  registry.json
  reference/                      # if VVLs are shared (Q21)
    reference.model.json
  customer/
    customer.model.json
    customer.ontology.json
  product/
    product.model.json
    product.ontology.json
oracle/                           # generated; git-ignored or LFS (Q24)
.gitattributes                    # *.model.json merge=stc ; *.ontology.json merge=stc
```

## 5. Model file (DEFAULT, illustrative)

```jsonc
{
  "$schema": "https://schemas.stc.invalid/model.schema.v1.json",
  "formatVersion": "1.0",
  "model":    { "id": "customer", "name": "Customer", "description": "…" },
  "settings": { "namingStandard": { "case": "snake", "maxLength": 64 }, "targets": ["databricks"],  // one target in v1 (D45, D48)
                "ddl": { "catalog": "lending", "schema": "customer", "checks": true } },  // optional; where the DDL puts the tables (D74)
  "imports":  [ { "model": "reference", "vvls": ["vvl_currency", "vvl_country"] } ],
  "vvls":     [ /* local valid value lists — §6 */ ],
  "objects":  [ /* conceptual/logical only (D46): attributes + metadata + physicalization; FK attributes only when declared with fkOf (D43) */ ],
  "relationships": [ … ],
  "physical": [ /* GENERATED, read-only — §5.1 */ ],
  "diagrams": [ /* LAST: layout, plus an optional tag filter per diagram (D66) */ ]
}
```

Cross-model references use `<modelId>:<objectId>`, resolved through `registry.json`. Imported objects appear on the canvas as read-only ghost nodes.

**Diagrams (D66):** each diagram is a subject area: `{ "id", "name", "tags"?, "nodes" }` shows the local objects carrying any of its `tags` (absent or empty = every object). Objects carry `tags`; `settings.tags` optionally declares the vocabulary (`TAG_UNDECLARED`, a warning).

Layout churn: `diagrams` last, keyed by ID, sorted; positions snap to a grid with integer coordinates; `stc merge` semantic 3-way merge driver auto-resolves layout conflicts.

### 5.1 Physicalization (D23)

- Physical objects are **always generated** by the physicalization engine from logical objects + `physicalization` params + target settings. Nothing in the physical layer is hand-edited.
- Patterns: `1:1`, `bridge` (M:N), `subtype.rollup`, `subtype.split`, `dv2.hub_sat` (later). History (scd2: one row per version) is a modifier, the named type `physicalization.history: "scd2"` (the only type today), that combines with an object pattern rather than a pattern of its own (D68).
- **Subtypes** (#39): an object may name a local `supertype` (no cycles; `SUPERTYPE_INVALID`), and a kind may have kinds of its own to any depth (D70). The **root** supertype's pattern decides the tables for its whole tree; every kind below it may only use `1:1`. With one level: `subtype.rollup` = one table for the supertype and its subtypes, subtype columns nullable, plus a `<supertype_slug>_type` STRING NOT NULL discriminator holding the subtype slug (`params.discriminatorColumn` pins its name), relationships to a subtype land on that table; `subtype.split` = the supertype table plus one table per subtype with its own attributes, keyed by the supertype's key as PK and FK. A root with kinds and no pattern uses `subtype.split` (D78). With an explicit `1:1`, or on an object that has no kinds (a subtype pattern there is a warning, D77), each object keeps its own `1:1` table. Subtypes are exclusive. Additive: model `formatVersion` 1.2 (D56). History (D68): under `subtype.split` the supertype and each kind table version independently and an FK to a kind references the kind's own surrogate key; under `subtype.rollup` the supertype's `history` decides for the shared table, and a kind's own is ignored. Under split a kind without history takes its link to the supertype as its primary key; that link is the supertype's business key when the supertype keeps history (#155). A kind with history is keyed by its own surrogate key, or by the link plus valid-from without one (`SCD2_NO_SURROGATE`). Deeper trees (D70): rollup puts every level's columns in the root's table in tree order, and its discriminator may name any non-root kind (a row may stop at a middle level; a kind's rows include its descendants'); split gives each level a table linked to its direct parent by the root's entity key.
- **Errors vs warnings** (D61): physicalization errors only where it cannot produce a correct, deterministic physical layer; every pattern choice is an overridable default and any modelling opinion is at most a warning.
- Physical-only concerns are **parameters**, not edits: naming standard, partitioning, clustering/Z-order, Delta table properties, audit columns, surrogate key strategy, physical type mapping per target.
- **Per-table overrides** (#85): `settings.surrogateKey`, `auditColumns`, `scd2` and `fkReferences` are model-wide defaults. An object's `physicalization.params` may set `surrogateKey` (`{ "strategy": "none" }` for none), `auditColumns` (`[]` for none) and `scd2` (column names; only with `history: "scd2"`, D68); a relationship's or registry link's may set `fkReferences` and, for a bridge, `auditColumns`. For that table only, `scd2` merges field by field with `settings.scd2` (a column the override leaves out keeps the settings name); the others replace the setting whole. Additive: model `formatVersion` 1.4 (D56).
- Every physical object carries `realizes` and `generatedBy: { pattern, engineVersion }`.
- The canvas shows the physical layer **read-only**; edit attempts point users to the logical object or the parameter that drives it.
- `stc physicalize --check` fails CI if the stored physical section differs from what the engine would generate (catches hand edits to the JSON).
- Stored in the model file, regenerated by `stc physicalize` (D25).
- **Foreign keys** are derived from relationships (D43). Relationships may carry `physicalization` (pinned FK column names, a bridge table name). The pattern is override-only (D62): omitted means `bridge` for M:N and FK columns otherwise. Alternatively an attribute of the relationship's `to` object may declare `fkOf { relationship, attr? }` (`attr`: the referenced `from` key attribute, omitted for a single key column); its column becomes that FK column under the derived column ID and still realizes the attribute. A composite key takes one `fkOf` attribute per key column (undeclared columns are still derived), and a declared attribute may itself be a key attribute, so keys are inherited down a chain (D75). Not allowed for M:N/bridge, the wrong side, a key the relationship does not reference, a different physical type, or the same FK column declared or pinned twice (`FK_ATTRIBUTE_INVALID`). FK columns of one table that would get the same name are shared or named from their links (D75); a key inherited in a loop is a warning (`FK_ATTRIBUTE_LOOP`). `removeRelationship` refuses while an attribute declares it. FK columns are `NOT NULL` only when the relationship or link has `toOptional: false` (D58), or a declared attribute is not nullable.
- **Cross-model links** in the registry may carry `physicalization { owner }`; the owner model's physical layer gets the bridge/FK columns, so physicalization reads other models through the registry (D44). `stc physicalize --registry` regenerates every affected model; `--check` over the registry catches cross-model drift.
- Physical IDs use `tbl_` / `col_` derived from logical IDs (D47). A difference only in `generatedBy.engineVersion` is a warning, not drift (D55).

## 6. Meta model / canonical metadata (D13, D22 — field list DEFAULT)

**Valid value list (VVL):** `id`, `name`, `description`, values in author order (D50) [`code`, `label`, `description`, `status` active/deprecated, `effectiveFrom/To`, optional `parent` (hierarchy), optional `weight` (for synthesis)]. Columns reference VVLs; they never copy them.

**Attribute:** identity (`id`, `name`, `businessName`, `description`, `synonyms`); type (`logicalType` from the closed set in D49, length/precision/scale, `nullable`, key role); value rules (`vvlRef`, min/max, format/regex, unique, default); distribution hints (cardinality, null rate, skew, date range, correlations); conditional applicability (`applicableWhen`, e.g. only populated for `product_type = SWAP`); derivation rule; governance (classification, owner, steward, source lineage).

**Object:** grain statement, business key (its attributes with key role primary, D67), volume estimate, temporal pattern (snapshot / SCD2 / event), cross-attribute rules (`maturity_date > start_date`), subject-area `tags` (D66).

**Relationship / registry link:** `from`, `to`, `cardinality` (for 1:N, `from` is the one side), and optionality `fromOptional` / `toOptional` (D58; absent = unspecified); optional `physicalization`.

**Expressions (D51):** `applicableWhen`, cross-attribute rules, derivations and DQ predicates are stored as a structured JSON `Expr` tree, e.g. `{ "op": "gt", "left": { "attr": "att_maturity_date" }, "right": { "attr": "att_start_date" } }`. Text forms above are shorthand.

## 6.5 The end-to-end loop (D39 — Mike's proven workflow)

| # | Step | Actor | STC piece | Status |
|---|------|-------|-----------|--------|
| 1 | Plug into an existing database | Forge (W1) | Plugin connectors (+ `stc import` for Databricks) | Plugin |
| 2 | Profile the data | Forge (W1) | Profiler lives in the plugin (D40) | Plugin |
| 3 | Rationalize the model | Modeler agent + human | Core ops | — |
| 4 | Expert review: gaps and expected product behaviour | Expert agents (accounting, reporting, …) | Forge (W1), user-editable expert panel | Plugin |
| 5 | Generate the model and meta store | Data modeler (agent/human) | Model file + meta model | Built in P0/P1 |
| 6 | Write DQ expectations | DQ agent / human | **DQ artifact** `<model>.dq.json` (`stc dq`) | P2, DEFAULT |
| 7 | Generate synthetic data shaped by DQ (scenario coverage) | Cogitator | `stc cogitator` + ledger | P2, DEFAULT |
| 8 | Load data | Tool | Local DuckDB via `stc query` (product); Databricks lower env via plugin | DEFAULT |
| 9 | Each expert produces ~6 business questions | Expert agents | Question set | — |
| 10 | Queries written against the model using the meta store | Query agent | `stc context` + `stc query` | — |
| 11 | Assess queries and model for improvement | Assessor | Forge (W1); proposals as ops → PR | Plugin |
| 12 | Iterate from step 3 | — | PR per iteration | — |

**Ownership (D40, D41):** steps 1–4, 9 and 11–12 (profiling, rationalizing, expert panel, questions, assessment, iteration) belong to the **Forge plugin (W1)**. Steps 5–8 and 10 use **STC primitives** (model + meta, DQ artifact, Cogitator, load/query, context). Every change the plugin makes goes through `stc apply` / `stc noosphere` / `stc dq` ops and lands as a PR.

## 7. Noosphere — ontology (D6, D6a, D15, D20)

**File:** `<model>.ontology.json`; JSON is the source of truth; OWL/Turtle and JSON-LD are exports.

**Contents:** concepts → objects, properties → attributes, relations, business terms and synonyms, metric definitions, business rules, validated join paths (including cross-model, via registry), example question → query pairs.

**Lower-environment loop (v1 target):**
1. `stc noosphere seed` — generated from conceptual/logical layers + meta model.
2. `stc cogitator` — oracle dataset from the meta model.
3. Plugin generates realistic business questions for the domain, with expected answers computed from the oracle.
4. An LLM answers each question using only `stc context`, and records the terms, rules and join paths it needed via `stc noosphere add-*`.
5. `stc noosphere validate` — an assertion becomes `validated` if it is consistent with the meta model and the questions relying on it match the oracle answer; otherwise `contested`.
6. The result is committed through a PR; reviewers only look at contested items.

**Provenance on every assertion:** `source` (generated/agent/human), `env`, agent/session, timestamp, evidence (question + query).

**Deferred (D20):** prod runtime store, sync-back.

## 8. Model registry (D16 — DEFAULT shape)

```jsonc
{
  "formatVersion": "1.0",
  "models": [
    { "id": "reference", "path": "reference/reference.model.json" },
    { "id": "customer",  "path": "customer/customer.model.json", "ontology": "customer/customer.ontology.json" },
    { "id": "product",   "path": "product/product.model.json",   "ontology": "product/product.ontology.json",
      "dq": "product/product.dq.json" }                                    // D60
  ],
  "links": [
    { "id": "lnk_holds", "from": "customer:obj_customer", "to": "product:obj_account",
      "relationship": "holds", "cardinality": "M:N",
      "physicalization": { "owner": "customer", "pattern": "bridge" } }   // D44
  ]
}
```
Cross-model links live only in the registry. `stc validate --registry` checks that every reference resolves. Links with `physicalization` are realized in the owner model's physical layer (D44). The canvas has a landscape view of models as clusters.

## 9. Cogitator (synthetic oracle) + Servitors (agent layer) (D14, D21 — split DEFAULT)

| Part | Nature | Where | Why |
|------|--------|-------|-----|
| Synthetic data generation (respects VVLs, rules, distributions, SCD2 history, `applicableWhen`, referential integrity across the registry) | Deterministic, seeded, reproducible | `packages/cogitator`, exposed as `stc cogitator` | Same seed → same oracle; testable; no LLM cost; usable in CI |
| Expected-answer computation | Deterministic (queries over oracle data) | `stc cogitator answer` | The oracle must be trustworthy |
| Question generation, answering, ontology growth | Agentic | Forge plugin (W1, D40/D42) calling `stc` | Where LLM judgment is needed |

Synth output: Parquet (default) / CSV / Delta, plus a manifest (seed, model version hash).

**Oracle independence (DEFAULT):** Cogitator generates questions from deterministic **templates** over the metadata (counts by VVL, filtered sums, top-N, SCD2 as-of, cross-model joins), and computes each reference query and expected answer from the template itself. LLMs only rephrase questions and attempt answers. An LLM never writes the answer key it is graded against.

## 10. CLI `stc` (DEFAULT)

```
stc init <name>
stc validate <file|--registry> [--strict] --json   # --strict: FMT_NOT_CANONICAL is an error (D57)
stc show <file> [--logical] [--object id] --json      # --logical: no physical/diagrams (#196)
stc context [--question "…"] --json
stc apply <file> <ops.json|-> [--dry-run]                   # D57; - reads stdin (#197); over MCP ops are inline
stc add entity|attribute|vvl|rel …
stc rename <file> <name|id> <new name> [--physical | --keep-physical] [--dry-run]   # --physical: a pinned table/column name follows (#225, D76); --keep-physical: pin the names that would change (D79)
stc rename <file> --map <names.csv> [--physical] [--dry-run]   # many at once, all or nothing: "old name,new name" per line (#298, D82)
stc unpin <file> [name|id ...] [--dry-run]     # pinned table/column names follow the model again; the whole model without names (#298, D82)
stc set <file> <name|id> <field=value…> [--dry-run]         # #225
stc physicalize <file|--registry> [--check]                 # --registry: D44
stc registry add|link|list
stc noosphere seed|add-term|add-synonym|add-rule|add-join-path|validate …
stc dq seed|add-expectation|add-scenario|check …
stc cogitator <file|--registry> --rows N --seed S [--include-violations] --out …
stc cogitator answer <questions.json>
stc compile ddl-databricks <file> [--mode create|alter --from <ref>]   # stc compile <targetId> (D35); alter: expand + contract files (D69)
stc compile noosphere-metric-view|noosphere-ossie|noosphere-ttl|noosphere-jsonld <file>
stc import ddl <file.sql> | stc import unity-catalog --warehouse <id> --catalog <c> --schema <s> [--unpin]
stc publish --registry --out site/
stc diff <a> <b> --format json|markdown|html
stc schema <name>                           # print a published JSON Schema (D57)
stc mcp                                     # MCP server over stdio (P2)
stc merge <base> <ours> <theirs> --path <path> [--layout ours|theirs]   # git: stc merge %O %A %B --path %P
```
Every command: `--json`, non-zero exit on failure, never writes an invalid file.

## 11. Phasing (DEFAULT)

- **P0 — Contracts + core + CLI:** JSON Schemas (model, VVL, registry, ontology), ops, serializer, validator, registry resolution, physicalization engine (`1:1`, `bridge`, `scd2`), `stc` core commands.
- **P1 — Canvas:** edit conceptual/logical objects, attributes, VVL assignment, relationships; read-only physical view (tables can be moved, D65); layers toggle; ghost nodes; layout; Custom Editor sync.
- **P2 — Semantic layer (lower env):** `stc cogitator`, `stc cogitator answer`, ontology seed/ops/validate, `stc context`, **MCP server** (D33). The agentic workflow is Forge (W1), not part of P2 (D40).
- **P3a — DDL, import, merge:** generator interface, Databricks DDL (create/alter), **DDL and Unity Catalog import** (D29), semantic merge driver, subtype patterns.
- **P3b — Exports, publish, review:** **metric view + Ossie + TTL/JSON-LD exports** (D30), **HTML publish** (D31), **visual PR diff + GitHub Action** (D32).
- **P4 — Later:** prod runtime + sync-back, erwin/PowerDesigner/dbt import, Collibra/Atlan connectors, Liquibase, DV2/dimensional templates, more DDL targets.

### 11.1 Roadmap beyond P4 (vision — not briefed, do not build)

Compile targets that follow from the thesis:
- **Data quality:** VVLs, min/max, formats, `applicableWhen` and cross-attribute rules → Lakeflow/DLT expectations, Great Expectations / dbt tests. A model change ships with its own tests.
- **Access policy:** attribute classification → Unity Catalog tags, column masks, row filters. Governance generated, auditable (SR 11-7 friendly).
- **Data contracts:** producer-facing contracts (ODCS or similar) per object.
- **Pipelines:** bronze → silver mappings with the STC silver layer as the target contract; mapping logic compiled into transforms (revisits the mapping work deliberately left out of base, D10).
- **Test fixtures:** Cogitator datasets as pipeline unit-test inputs.
- **More semantic targets:** dbt MetricFlow, Snowflake semantic views, LookML.

**Cogitator as a product:** domain-faithful synthetic data + question set + LLM-independent answer key = an accuracy benchmark for Genie, Cortex Analyst or any in-house text-to-SQL agent, before it is trusted with real data.

**Strategic position:** cross-platform, design-time source of truth that compiles *into* platform features (Unity Catalog, Genie, etc.) and verifies them, rather than competing with platform-native semantic layers.

## 12. Out of scope for v1

Real-time collaboration; mapping scorer/profiler; DSL; monetization; prod ontology runtime; hand-edited physical objects.

## 13. Draft acceptance criteria for P0 (DEFAULT — for build agents)

- A golden **sample domain** (fictional retail lending: Customer, Product, Reference models + registry) ships in `examples/` and is used by all tests. **No real bank data or schemas.**
- `stc validate` catches: schema errors, dangling IDs, cross-model refs that don't resolve, VVL refs that don't exist, physical drift (`--check`).
- Serialization round-trip is byte-identical; key ordering is deterministic.
- `stc apply` is atomic: on any failed op, the file is unchanged.
- Physicalization of `bridge` and `scd2` matches golden snapshots.
- `stc diff` reports added/removed/changed objects, attributes, relationships and VVL values by ID, not by line.

## 14. How to build

Product: `briefs/P0-core-cli.md` → `P1-canvas.md` → `P2-dq-cogitator-noosphere.md` → `P3a-ddl-import-merge.md` → `P3b-exports-publish-review.md`, in order. Forge plugin: `briefs/W1-forge-plugin.md` (separate repo; starts after P2). Each brief has scope, deliverables, acceptance criteria and explicit non-goals. A phase is done only when all of its acceptance criteria pass in CI. P4 items are not briefed yet.

## 15. Open questions log

| # | Question | Status | Answer |
|---|----------|--------|--------|
| Q1–Q6, Q8, Q11–Q13 | Earlier rounds | ANSWERED | See D-table |
| Q7 | MCP server wrapper | ANSWERED | P2 (D33) |
| Q9 | Reverse engineering | ANSWERED | DDL + Unity Catalog in P3a (D29); others P4 |
| Q10 | Monetization | DEFERRED | D8 |
| Q14 | Physicalization approach | ANSWERED | Generated only, no hand edits (D23) |
| Q15 | Product name | ANSWERED | D28 |
| — | Shortlist was: **STC** ("Schema Template Construct", CLI `stc`), **Noosphere**, **Cogitator** (`cog`), **Machine Spirit**, **Binharic**. Candidate family: STC = product, Noosphere = ontology layer, Cogitator = oracle/synth, Servitors = agents (internal names only). Trademark check required before any commercial release | CLOSED | |
| Q16 | Prod ontology runtime + sync-back | DEFERRED | D20 |
| Q17 | Meta model field list | DEFAULT | §6 list; VVLs per D22/D24 |
| Q18 | Oracle generator scope | ANSWERED | Claude Code plugin for agentic part (D21); split DEFAULT §9 |
| Q19 | Registry across repos | DEFAULT | One registry per repo for v1 |
| Q20 | Canvas vs. semantic layer as wedge | ANSWERED | D19 |
| Q21 | VVL location | ANSWERED | Both (D24) |
| Q22 | Physical stored vs computed | ANSWERED | Stored, regenerated by command (D25) |
| Q23 | Synth language | ANSWERED | TypeScript (D26) |
| Q24 | Oracle data in Git? | DEFAULT | Git-ignored; regenerated from seed + model hash |
| Q25 | Physical-only params | ANSWERED | D27 |
| Q26 | Rust | ANSWERED | Option (c): TS now, pure core, port later if needed (D26) |
| Q27 | Profiler / brownfield entry | ANSWERED | Lives in the Forge (W1) (D40) |
| Q28 | DQ artifact: where does it live (meta model rules vs. a sibling `<model>.dq.json`)? Does it name **scenarios** with coverage targets? Should Cogitator also generate deliberately failing rows? | DEFAULT | Sibling `<model>.dq.json`; named scenarios with coverage targets; optional labelled violation rows (`--include-violations`) |
| Q29 | Expert panel: fixed or configurable per domain? Defined as files in the repo (role, mandate, knowledge sources)? Who are the default experts? | ANSWERED | User-editable in the Forge (W1) (D40); default panel OPEN in W1 |
| Q30 | Answer key: expert questions are LLM-written. Who decides the correct answer: expert-stated expectations, the Cogitator ledger from DQ scenarios, or both? Must stay independent of the query agent | DEFAULT | Cogitator ledger is the answer key; experts state expected behaviour, not numbers; plugin maps questions to scenarios |
| Q31 | Load target | DEFAULT | Product: local Parquet/Delta files + DuckDB. Loading into Databricks lower env: plugin |
| Q33–Q46 | Architecture review questions (ARCHITECTURE.md Q1–Q14, answered 2026-12-10) | ANSWERED | D43–D57 |
| Q32 | Assessment output: findings only, or proposed ops (model/meta/DQ/Noosphere) opened as a PR? Human gate before applying? | ANSWERED | Plugin concern (D40); all changes land as PRs |
