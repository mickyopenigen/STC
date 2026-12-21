# @stc/dq

The DQ artifact `<model>.dq.json` (SPEC D37): expectations and scenarios that drive Cogitator. Pure TypeScript:
no Node APIs, runtime dependencies only `@stc/core` and `@stc/schema`.

## API

```ts
import { dqKind, newDq, seed, checkSatisfiable, toSql } from '@stc/dq';

dqKind                                    // DocumentKind for core's load / applyOps / serialize / diff
newDq(modelId): DqDoc                     // empty document, ready for seed ops
seed(model, registry?): AddExpectationOp[]            // baseline expectations from the meta model
checkSatisfiable(model, dq, registry?): Diagnostic[]  // everything that blocks generation
toSql(expectation, 'duckdb', model, registry?): string // failing-rows query; never executed here
```

- **Ops:** `addExpectation`, `removeExpectation`, `addScenario`, `removeScenario` (`dqOpBatch` in
  `dq.schema.v1.json`). IDs are optional and derived from the name (`exp_`, `scn_`, D59). `removeScenario` is
  refused while another scenario lists it in `dependsOn`. The kind's rule reads the model from
  `ctx.registry.model(doc.model)`; without a registry it warns `REF_CROSS_UNCHECKED` on `/model`.
- **`seed`:** per attribute `notNull` (nullable false), `inVvl` (vvlRef), `range` (min/max), `format`
  (pattern), `unique`, each scoped by the attribute's `applicableWhen`; per object a primary-key `unique`
  (not on objects with history), a `rowRule` per rule, and `noOverlap` + `noGaps` for objects with history; `referential` per
  relationship and per registry link this model owns. All severity `error`, source `generated`, IDs from the
  model IDs. Same model, same ops.
- **`checkSatisfiable`:** duplicate IDs; references (`REF_DANGLING`, `REF_CROSS_*`, `VVL_CODE_UNKNOWN`);
  check shapes (`DQ_CHECK_INVALID`); and `DQ_SCENARIO_UNSATISFIABLE` for a valid or edge scenario that no row
  can match, naming the blocking rule: its own predicate, a hard (`error`) expectation, or a model constraint
  (whatever `seed` derives). Violation scenarios only need a consistent predicate. The analysis is sound, not
  complete: it covers conjunctions of comparisons, `in`, `isNull` and their negations, plus coverage against
  `unique` and `rowCount`; an `or` is not analysed and Cogitator reports what is left.

## Semantics

- **Three-valued logic,** as in SQL and core's `evaluateExpr`: a row fails a row rule, range, format or
  inVvl check only when the check is FALSE, so a NULL value passes (use `notNull` to forbid it). A scenario
  predicate and an `applicableWhen` must be TRUE.
- **`unique`** ignores rows with a NULL key column. **`aggregate`** fails when the comparison is not TRUE,
  so an aggregate over no rows (NULL) fails. **`referential`** checks every FK realizing the relationship,
  skipping FKs with a NULL column (MATCH SIMPLE).
- **History (scd2) intervals** are half-open `[valid_from, valid_to)`, `valid_to` NULL on the current version, per
  business key (the primary-key attributes, `keyRole: "primary"`). `noOverlap` fails a version that starts
  before an earlier one ends; `noGaps` fails a version whose successor starts after it ends.

## Data layout for `toSql`

The query reads the model's generated physical tables, so the physical layer must be current
(`stc physicalize --check`):

- table `"<modelId>"."<physical table name>"` (a DuckDB schema per model; registry-link bridges live in the
  owner model), columns by physical name;
- the result rows are the failures (zero rows = pass). Row-level checks `SELECT *`, so a row-index column
  the caller adds to the view comes back with each failing row.

Objects realized by a subtype table are not compiled yet (`toSql` throws).
