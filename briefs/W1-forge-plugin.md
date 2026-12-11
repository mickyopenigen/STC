# Brief W1 — Forge (workflow plugin for STC)

**Goal:** **Forge** is a Claude Code plugin that runs the end-to-end loop (SPEC §6.5) on top of STC. It owns everything that needs judgement or touches source systems: connecting, profiling, rationalizing, the expert panel, business questions, query writing, assessment and iteration. It changes models **only through `stc`** (CLI or MCP), and **a human approves every iteration** before the next one starts.
**Separate repository from STC (D40).** **Prerequisite:** STC P2 complete. **Read first:** STC docs/SPEC.md §6.5, D37–D42; this brief.

## Hard rules
1. **Clean room.** No code, configs, prompts, schemas or data from any prior POC or employer system. Build new, or use existing open-source libraries.
2. **Writes only through STC.** Forge never edits `*.model.json`, `*.dq.json`, `*.ontology.json` or `registry.json` directly; it calls `stc apply`, `stc dq`, `stc noosphere`.
3. **Source systems are read-only.** The profiler only issues `SELECT`/metadata queries.
4. **Answer-key independence.** The query agent never sees expected answers; no agent writes the answer key (it comes from the Cogitator ledger via `stc cogitator answer`).
5. **Human in the loop.** Every iteration ends in a PR and a stop; the loop continues only when a human approves (D42).

## Repository shape

```
forge/
  .claude-plugin/plugin.json
  commands/                         # /forge:<stage>
    init.md  profile.md  rationalize.md  review.md  model.md
    dq.md  synth.md  ask.md  assess.md  loop.md
  agents/                           # Forge's own subagents
    modeler.md  dq-author.md  query-writer.md  assessor.md
  experts/                          # TEMPLATES only; the real panel lives in the user's repo
    _template/expert.md
    examples/accounting/expert.md
    examples/reporting/expert.md
  profiler/                         # Python package (D-W1)
    pyproject.toml  forge_profiler/  tests/
  skills/                           # modeling standards, DQ patterns, query style
```

### User's repo (created by `/forge:init`)
```
forge/
  config.json                       # sources (connection refs, never secrets), iteration settings
  panel/
    <expert-id>/
      expert.md                     # role, mandate, what "good" looks like, question focus
      knowledge/                    # user-supplied context: policies, standards, report specs, glossaries
  runs/<iteration>/                 # profile, findings, questions, evidence, assessment (git-tracked)
```

## Expert panel (D38, D40)
- **Fully user-defined.** Forge ships no mandatory experts, only a template and two examples (accounting, reporting) that `/forge:init` can copy if asked.
- `expert.md` frontmatter: `id`, `name`, `role`, `mandate`, `questionCount` (default 6), `focusObjects` (optional model IDs); body: what "good" looks like, behaviours to check, known pitfalls.
- `knowledge/` holds **context per expert** (markdown, PDF, text). Forge loads it into that expert's context only; large sets are chunked and retrieved by relevance. Never shared across experts unless the user copies it.
- Experts run as subagents with their mandate + knowledge + `stc context`; they never get write tools.

## Profiler (Python, D40)
- Python package `forge_profiler`, invoked by Forge commands as a CLI (`forge-profile --source <ref> --out runs/<n>/profile.json`).
- **Connectors (v1 DEFAULT):** Databricks (SQL warehouse) first; Oracle, SQL Server and Postgres through SQLAlchemy dialects. Credentials come from env vars / existing CLI profiles, never from files in the repo.
- **Profile output** (`profile.json`, documented JSON Schema): per table: row count, candidate keys; per column: type, null rate, distinct count, top values with frequencies, min/max, patterns, **conditional population** (column populated only when another column has certain values), candidate VVLs; candidate FKs from name + value overlap.
- Sampling and limits are configurable; nothing beyond aggregates and top-N values leaves the source (no raw row dumps in `runs/`).
- Use existing open-source profiling libraries where they fit; build the conditional-population and FK-candidate logic if they don't.

## Loop stages

| Stage | Command | Does | Output / writes |
|------|---------|------|-----------------|
| setup | `/forge:init` | Create `forge/` in the user's repo, panel scaffold, config | files |
| 1–2 | `/forge:profile <source>` | Read-only connect + profile | `runs/<n>/profile.json` |
| 3 | `/forge:rationalize` | Modeler agent proposes a rationalized logical model from the profile (+ existing model if any) | `stc apply` ops |
| 4 | `/forge:review` | Each expert assesses gaps and states expected product behaviour | `runs/<n>/findings/<expert>.md`; DQ scenario proposals |
| 5 | `/forge:model` | Modeler completes model + meta store (VVLs, rules, applicability) from findings | `stc apply` ops |
| 6 | `/forge:dq` | DQ author writes expectations + scenarios (coverage targets, `expectedBehaviour` from experts) | `stc dq` ops |
| 7–8 | `/forge:synth` | `stc cogitator` with coverage; optional load into a Databricks lower env (config flag) | data dir (git-ignored), manifest in `runs/` |
| 9 | `/forge:ask` | Each expert writes `questionCount` business questions, each mapped to a scenario-based answer spec | `runs/<n>/questions.json`; `stc cogitator answer` |
| 10 | (in `/forge:ask`) | Query writer answers each question using only `stc context` + `stc query` | `runs/<n>/evidence.json` |
| 11 | `/forge:assess` | Compare results with ledger answers; classify each failure as model / meta / DQ / Noosphere / question gap; propose ops; record learnt terms via `stc noosphere` | `runs/<n>/assessment.md`, ops |
| 12 | `/forge:loop` | Runs 3–11, opens **one PR per iteration**, then **stops for human approval** | PR |

### Human gate (D42)
- After each iteration: PR with model/meta/DQ/Noosphere diffs (`stc diff --format markdown`), assessment, pass rate per expert, and contested items.
- The human approves (merge) or edits; `/forge:loop --continue` reads the merged state and starts the next iteration. No auto-merge, no unattended multi-iteration runs.

## Acceptance criteria
- [ ] `/forge:init` scaffolds the panel; adding an expert folder with `knowledge/` makes it appear in `/forge:review` and `/forge:ask` with no code change.
- [ ] An expert's knowledge files are present in that expert's context and absent from others' (test with sentinel documents).
- [ ] Profiler against a fixture Postgres (docker) produces `profile.json` matching a golden file, including a conditional-population finding and a candidate FK; it issues no non-SELECT statements.
- [ ] Full loop on the STC example domain: one iteration produces a PR containing stc-made changes only (checked: every changed STC file passes `stc validate --registry` and was written by `stc`).
- [ ] The query writer's transcript never contains expected answers (test by scanning for ledger values).
- [ ] `/forge:loop` stops after one iteration and does nothing further until `--continue`.

## Non-goals
Building STC features (request them in STC instead); prod Noosphere runtime/sync-back (D20); a UI beyond Claude Code; storing credentials; porting any prior POC.
