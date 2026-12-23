# Rename an object or attribute

Renaming an object or attribute renames its table or column too, unless that name is pinned. STC tells you when that happens, and you can keep the old name.

## On the canvas

Select the object or attribute and press F2, or change **Name** in its properties. If the table or column would get another name, STC shows the old and the new name and asks what to do:

- **Rename the table too** (or **Rename the column too**): the table gets the new name. If the old name was pinned, the pin is removed.
- **Keep the name** and the old name: only the name in the model changes. The old name is pinned if it was not yet.
- **Cancel**: nothing changes.

The question also lists other columns that would change, such as foreign key columns in other tables. **Keep the name** keeps those too. STC does not ask while something still has its first name, such as "New object".

## In a terminal

`--dry-run` shows what would happen without changing the file:

<!-- run: sample -->
```console
$ stc rename product/product.model.json Account "Deposit account" --dry-run
Dry run: Renamed Account to Deposit account.
The table is renamed too: account → deposit_account.
Add --keep-physical to keep the old name.
$ stc rename product/product.model.json Account "Deposit account" --keep-physical
Renamed Account to Deposit account.
These names stay as they are: account.
```

Without `--keep-physical`, the table is renamed.

## Pin a name

A pinned name stays the same whatever you call the object. Keeping a name during a rename pins it for you. You can also do it yourself.

On the canvas, open the object, then **Advanced**, then **Physicalization**. Set **Pattern** to **1:1** if it is empty. Then:

- for the table, fill in **Table name**.
- for a column, add a line under **Column overrides** with the attribute and the **Column name**.

In a terminal:

<!-- run: sample -->
<!-- file: ops.json -->
```json
[
  {
    "op": "setPhysicalization",
    "target": "obj_loan",
    "physicalization": {
      "pattern": "1:1",
      "params": {
        "tableName": "loan",
        "columns": [{ "attr": "att_principal", "physicalName": "principal" }]
      }
    }
  }
]
```

```console
$ stc apply product/product.model.json ops.json
1 op(s) applied.
$ stc rename product/product.model.json Loan "Loan agreement"
Renamed Loan to Loan agreement.
The table keeps its pinned name loan. Run stc rename "product/product.model.json" obj_loan "Loan agreement" --physical to rename the table too.
$ stc rename product/product.model.json Principal "Amount borrowed"
Renamed Loan agreement.Principal to Amount borrowed.
The column keeps its pinned name principal. Run stc rename "product/product.model.json" att_principal "Amount borrowed" --physical to rename the column too.
```

Add `--physical` to rename the table or column as well. `--dry-run` shows what would happen without changing the file.

Import pins the names that STC would not have made itself, such as `CustMaster`. It does not pin a name such as `customer`, because STC makes the same one.

## Remove the pins

To let every table and column follow the names in the model again, run **STC: Unpin Table and Column Names** in VS Code.

## If the table is already deployed

`deploy.sql` creates a new, empty table under the new name. To rename the deployed table and keep its data, [compile an alter script](update-deployed-tables.md). Queries that use the old name need changing either way.

## What does not change

The ID (`obj_loan`) stays the same after a rename. Relationships, diagrams and links from other models keep working.
