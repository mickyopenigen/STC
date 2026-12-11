# Brief P0 — Contracts, core and CLI

**Goal:** agents can create, change, validate, diff and physicalize models through `stc`, with no UI. Everything later builds on this.
**Read first:** docs/SPEC.md §2 (incl. D43–D57), §3, §5, §5.1, §6, §8, §10, §13; CLAUDE.md; docs/ARCHITECTURE.md §12 (P0 detail) and "Resolved product decisions".

## Scope

### 1. JSON Schemas (`packages/schema`)
- `model.schema.v1.json`: sections in fixed order: `$schema`, `formatVersion`, `model`, `settings`, `imports`, `vvls`, `objects`, `relationships`, `physical`, `diagrams`.
- `registry.schema.v1.json` (SPEC §8).
- `ontology.schema.v1.json`: stub only (full shape in P2); enough for `stc validate` to accept an empty Noosphere file.
- Objects carry `layers` (subset of `conceptual|logical`; physical exists only in the generated `physical` section, D46), `realizes`, optional `physicalization { pattern, params }`.
- Relationships carry optional `physicalization` (`bridge` for M:N; pinned FK column names). Logical objects never list FK attributes; FK columns are derived (D43).
- Registry links carry optional `physicalization { owner, pattern, … }` (D44).
- `settings.targets` has at most one entry (D45). `settings.namingStandard` is structured: `{ case, maxLength, abbreviations, reservedWords, tablePrefix, tableSuffix }` and governs physical names only (D48).
- `logicalType` is the closed set in D49. VVL values keep author order (D50).
- `applicableWhen`, cross-attribute rules and derivations are stored as the structured `Expr` tree (D51). P0 stores and reference-checks them; P2 evaluates them.
- `$schema` uses the placeholder host `https://schemas.stc.invalid/` (D53). Additive optional fields are minor `formatVersion` bumps (D56).
- Attributes and VVLs carry the full meta-model field list in SPEC §6. All fields optional except identity and type.

### 2. IDs
- Format: `<prefix>_<slug>`: `obj_`, `att_`, `rel_`, `vvl_`, `dgm_`, plus `lnk_` (registry links) and the generated `tbl_` / `col_` (D47). Slug derived from name at creation, then **immutable** (renames change `name`, never `id`).
- Physical IDs derive from logical IDs, never from physical names: `tbl_<logical-or-rel-or-link-slug>`, `col_<table-slug>__<att-slug or role>`.
- Collisions get a numeric suffix. Cross-model refs: `<modelId>:<id>`.

### 3. Core (`packages/core`)
- **Graph:** load → typed in-memory model; resolve imports and cross-model refs via a registry object passed in (no file access).
- **Operations** (typed, each with validate + apply + inverse for undo):
  `addObject, updateObject, removeObject, addAttribute, updateAttribute, removeAttribute, moveAttribute, addRelationship, updateRelationship, removeRelationship, addVvl, updateVvl, addVvlValue, updateVvlValue, moveVvlValue, deprecateVvlValue, assignVvl, setPhysicalization (object or relationship), setLayers, setLayout, addImport, removeImport`.
  `apply(model, ops[]) → { model, inverseOps } | { errors }`, all-or-nothing.
- **Serializer:** deterministic (CLAUDE.md rule 5). Layout coordinates rounded to a grid (default 20).
- **Validator:** schema errors; dangling IDs; unresolved cross-model refs; unknown VVL refs; VVL value codes unique; relationship endpoints exist; `realizes` targets exist; naming standard (configurable rules); physical drift (compare stored `physical` with a fresh run; across the registry for cross-model links); an `engineVersion`-only difference is a warning (D55); `FMT_NOT_CANONICAL` warning when a file is not in canonical form (D57); `objects[].layers` containing `physical` is an error (D46). Each error carries `code`, `severity`, `path` (JSON pointer), `objectId`, `message`.
- **Physicalization engine:** patterns `1:1`, `bridge`, `scd2`. Inputs: logical objects and relationships + `physicalization.params` + `settings` + a registry view (for registry links this model owns, D44) (naming standard, surrogate key strategy, audit columns, partitioning/clustering, table properties, type mapping per target). Output: physical objects with `realizes` and `generatedBy { pattern, engineVersion }`, including FK columns derived from relationships (D43) and bridges/FKs for owned registry links (D44). Pure and deterministic.
- **Semantic diff:** `diff(a, b) → changes[]` keyed by ID: added/removed/changed for objects, attributes, relationships, VVLs and VVL values, with field-level before/after. Layout changes are reported separately and can be filtered out.

### 4. CLI (`packages/cli`)
`stc init | validate [--strict] | show | apply [--dry-run] | add | physicalize [--check] [--registry] | registry add|link|list | diff | schema <name>`
- All commands accept `--json`; human output otherwise.
- Exit codes: 0 ok, 1 validation failure, 2 usage error, 3 I/O error.
- Writes are atomic (temp file + rename) and only after validation passes.
- `stc add entity|attribute|vvl|rel` are thin sugar that build ops and call `apply`.
- `stc apply --dry-run` validates and applies in memory and writes nothing; `stc schema <name>` prints a published JSON Schema (D57).
- `stc physicalize --registry` regenerates every model in the registry; with `--check` it fails on any model's drift (D44).
- `stc registry link` accepts link physicalization (owner, pattern).

### 5. Example domain (`examples/retail-lending`)
Fictional. Models: `reference` (currency, country, product type VVLs), `customer` (Customer, Address with an M:N relationship to exercise `bridge`, Customer as `scd2`), `product` (Account, Loan). Registry with a `customer:obj_customer → product:obj_account` "holds" M:N link, physicalized as a bridge owned by `customer` (D44).

## Acceptance criteria
- [ ] Round trip load → serialize is byte-identical for every example file.
- [ ] Shuffling keys in an input file and re-serializing yields the canonical output.
- [ ] `stc apply` with one bad op in a batch of ten leaves the file byte-identical and exits 1 with the failing op's index.
- [ ] Every validator error code has a failing fixture and a test.
- [ ] `bridge` and `scd2` physicalization match golden snapshots; re-running `stc physicalize` is a no-op.
- [ ] The cross-model "holds" bridge appears in `customer`'s physical layer and matches a golden snapshot; changing `product:obj_account`'s key makes `stc physicalize --registry --check` exit 1 for `customer`.
- [ ] FK columns are generated from relationships (no FK attributes on logical objects), with pinned names honoured.
- [ ] Hand-editing a physical column in the JSON makes `stc physicalize --check` exit 1.
- [ ] `stc diff` between two example versions reports changes by ID; a rename shows as `changed name`, not remove/add.
- [ ] `stc validate --registry` fails when a cross-model ref points to a missing object.
- [ ] `core` has no runtime dependencies beyond `@stc/schema`, and `schema`'s generated validators have none (enforced by tests that check `package.json` and the import specifiers in built `dist/`).

## Non-goals
Canvas, VS Code extension, DDL, Noosphere content, Cogitator, merge driver, `subtype.*` and `dv2.*` patterns, reverse engineering.
