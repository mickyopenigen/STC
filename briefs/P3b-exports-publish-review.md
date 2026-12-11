# Brief P3b — Exports, publishing and PR review

**Goal:** people outside VS Code can see and review the model, and Noosphere feeds Databricks Genie and other tools through open formats.
**Prerequisite:** P2 and P3a complete (the PR diff Action uses P3a's `stc physicalize --check` and merge-ready files). **Read first:** docs/SPEC.md §7, D30–D32; CLAUDE.md.

## Scope

### 1. Noosphere exports (D30)
- `stc compile noosphere-metric-view`: Unity Catalog metric view YAML per fact-like object, built from Noosphere metrics, dimensions from attributes/VVLs, joins from validated join paths. Only `validated` assertions by default (`--include proposed` to override).
- `stc compile noosphere-ossie`: Apache Ossie (formerly OSI) YAML, pinned to the released spec version (0.1.x); semantic model, datasets, relationships, metrics. Validated against the spec's schema in CI.
- `stc compile noosphere-ttl` / `noosphere-jsonld`: OWL classes for concepts, datatype/object properties, SKOS labels for terms and synonyms, provenance as annotations.

### 2. Publish (D31)
- `stc publish --registry --out site/`: static, read-only HTML (no server): landscape view, per-model diagrams rendered with the canvas components, object/attribute pages with full metadata, VVL pages with usage, Noosphere terms/metrics/rules with status, client-side search. Deterministic output; works from `file://` and GitHub Pages.

### 3. Visual PR diff (D32)
- `stc diff <a> <b> --format markdown|html`: grouped by model → object; added/changed/removed with field-level before/after; VVL value changes; physical changes shown separately; layout-only changes collapsed.
- GitHub Action `stc-diff`: on PRs touching `*.model.json` / `*.ontology.json`, diffs against the base branch, posts or updates a single PR comment (markdown summary + link to an HTML artifact), and runs `stc validate --registry` and `stc physicalize --check` as required checks.

## Acceptance criteria
- [ ] TTL export loads in an RDF parser (rdflib or N3.js) without errors.
- [ ] Ossie export validates against the pinned Ossie schema; metric view YAML for the example domain matches golden files and is accepted by Databricks (manual check, documented).
- [ ] `stc publish` output is deterministic, has no external network requests, and opens from `file://`.
- [ ] The GitHub Action posts exactly one comment per PR (updated on new pushes) and fails the check on validation errors or physical drift.

## Non-goals
Collibra/Atlan connectors, hosted portal with login/comments, other semantic-layer formats (LookML, dbt MetricFlow, Snowflake semantic views) — all P4.
