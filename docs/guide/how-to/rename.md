# Rename an object or attribute

Renaming an object or attribute renames its table or column too, unless that name is pinned. STC tells you when that happens, and you can keep the old name.

## On the canvas

Double-click the object or attribute and change **Name**. For an object you can also click it and press **Rename** under the diagram. F2 does the same. If the table or column would get another name, STC shows the old and the new name and asks what to do:

- **Rename the table too** (or **Rename the column too**): the table gets the new name. If the old name was pinned, the pin is removed. Enter chooses this.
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
To let every pinned name follow, run stc unpin "product/product.model.json".
$ stc rename product/product.model.json Principal "Amount borrowed"
Renamed Loan agreement.Principal to Amount borrowed.
The column keeps its pinned name principal. Run stc rename "product/product.model.json" att_principal "Amount borrowed" --physical to rename the column too.
To let every pinned name follow, run stc unpin "product/product.model.json".
```

Add `--physical` to rename the table or column as well. `--dry-run` shows what would happen without changing the file.

Import pins the names that STC would not have made itself, such as `CustMaster`. It does not pin a name such as `customer`, because STC makes the same one.

## Remove the pins

To let every table and column follow the names in the model again, run **STC: Unpin Table and Column Names** in VS Code, or `stc unpin` in a terminal. Partitioning, types and other table settings stay as they are.

```console
$ stc unpin product/product.model.json
1 table and 1 column now follow the names in the model:
  loan → loan_agreement (principal → amount_borrowed)
If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.
```

Name objects, attributes or relationships to do it only for those: `stc unpin <file> Loan "Account.Opened on"`. An object includes all its columns. If two columns would get the same name, the old name stays and STC tells you.

## Rename many things at once

On the canvas, click **Names** in the toolbar. A table lists every object, attribute and relationship, with the old name on the left. This table also opens by itself after you import a file in VS Code.

1. Type the new name on the right. A line you leave empty keeps its name. Enter goes to the next line.
2. Click **Rename all**, or press Ctrl+Enter.

Tables, columns and foreign keys get the new names too, also where the old name was pinned. If a line cannot be used, STC shows why next to it and changes nothing. One undo takes back the whole rename.

You can close the table with Escape and open it again with **Names**. What you typed is still there until you close the model.

In a terminal, write the old and new names in a file, one pair per line. A spreadsheet with two columns, saved as CSV, works too:

<!-- file: names.csv -->
```csv
old,new
Account,Deposit account
Account.Opened on,Opening date
Loan agreement,Loan
```

```console
$ stc rename product/product.model.json --map names.csv
Renamed 3 names from names.csv.
2 tables and 1 column renamed too:
  account → deposit_account (opened_on → opening_date)
  loan_agreement → loan
If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.
```

Either every name changes or none does. The order of the lines does not matter, and two names can be swapped. Foreign key columns follow the key they point to. Pinned names stay unless you add `--physical`. If a line cannot be used, STC says which one and why.

## If the table is already deployed

`deploy.sql` creates a new, empty table under the new name. To rename the deployed table and keep its data, [compile an alter script](update-deployed-tables.md). Queries that use the old name need changing either way.

## What does not change

The ID (`obj_loan`) stays the same after a rename. Relationships, diagrams and links from other models keep working.
