# Fix a reported problem

Click the problem in the canvas's **Problems** list. STC opens the item to change and marks the field in red. The text after **Fix:** says what to do, and some problems have a button that does it for you.

## On the canvas

1. Open **Problems** at the top left. It opens by itself when there are errors, but not for a new object that has no attributes yet. It is hidden when there is nothing to report. Problems are grouped by object.
2. Click a problem to go to the object, attribute or relationship.
3. Make the change, or press the button in the problem if it has one. The problem disappears as soon as it is fixed.

One mistake can cause many errors. The list shows the cause and folds the rest under it, for example **5 errors caused by this**. Fix the cause and they all disappear.

### A missing key

When relationships point to an object without a key, press **Make Customer number the key of Customer**. STC offers this button when it is clear which attribute is the key: the one that was the key before, or the only one marked as unique or as an alternate key. Otherwise, choose the attribute under **Key of Customer** and press **Make it the key**.

If a problem appeared after your last change, Ctrl+Z undoes that change.

**Learn more** under a problem opens this guide at the explanation of that problem.

VS Code's own Problems panel shows every error and warning, without folding any. Click a problem's code there to open its explanation. Open the file as text to get a light bulb with quick fixes.

## Errors and warnings

- An **error** means STC cannot generate correct tables. You cannot compile until it is fixed.
- A **warning** means the tables are correct but may not be what you want. You can compile, and you can [turn the warning off](#turn-a-warning-off).

While an error stops STC from generating the tables, it also reports that the tables in the file are out of date (PHYSICAL_DRIFT). Fix the other error first.

## In a terminal

`stc validate` lists the problems. Here the interest rate gets a fixed column name that the principal already uses:

<!-- run: sample -->
<!-- file: ops.json -->
```json
[
  {
    "op": "setPhysicalization",
    "target": "obj_loan",
    "physicalization": { "pattern": "1:1", "params": { "columns": [{ "attr": "att_interest_rate", "physicalName": "principal" }] } }
  }
]
```

```console
$ stc apply product/product.model.json ops.json
1 op(s) applied.
product/product.model.json
  warning NAMING_VIOLATION /objects/1: Physical column (in tbl_loan) name "principal" is used twice.
    fix: Rename one of the two logical elements, or pin a different physical name.
$ stc validate product/product.model.json --registry
product/product.model.json
  error NAMING_VIOLATION /objects/1: Physical column (in tbl_loan) name "principal" is used twice.
    fix: Rename one of the two logical elements, or pin a different physical name.
  error PHYSICAL_DRIFT /physical/1/columns/4/name: col_loan__interest_rate is changed (/name).
    fix: Fix NAMING_VIOLATION at /objects/1 first: stc physicalize refuses while it stands.
```

The line under the file name gives the severity, the code and where the problem is. `/objects/1` is the second object in the file.

`stc explain NAMING_VIOLATION` tells you more about a code. The [Problem codes](../reference/problem-codes.md) page has the same text.

## Common problems

| You see | Do this |
| --- | --- |
| Two columns with the same name ([NAMING_VIOLATION](../reference/problem-codes.md#naming_violation)) | Rename one attribute, or [pin another column name](rename.md#pin-a-name). If one is a foreign key, set **Foreign key column names** on the relationship |
| A table with no primary key ([TABLE_NO_PRIMARY_KEY](../reference/problem-codes.md#table_no_primary_key)) | Set **Key** to **Primary (business key)** on the attributes that identify a row, or [add a surrogate key](add-a-surrogate-key.md) |
| The tables are out of date ([PHYSICAL_DRIFT](../reference/problem-codes.md#physical_drift)) | Press **Regenerate the tables**, or run `stc physicalize` |
| A reference to another model could not be checked ([REF_CROSS_UNCHECKED](../reference/problem-codes.md#ref_cross_unchecked)) | Add `--registry` to the command |
| A list from another model is not imported ([REF_CROSS_NOT_IMPORTED](../reference/problem-codes.md#ref_cross_not_imported)) | [Import the code list](../concepts/multiple-models.md#import-a-code-list) |
| A foreign key to a table with history ([SCD2_FK_BUSINESS_KEY](../reference/problem-codes.md#scd2_fk_business_key)) | Filter every join to one version, or let the foreign key use the surrogate key. See [History](../concepts/history.md#which-foreign-key-should-i-use) |

## Turn a warning off

Set the code to `off` under `diagnostics` in the [model settings](../concepts/models-and-layers.md#model-settings). This works for warnings only.
