# Import Databricks DDL

Right-click a `.sql` file in VS Code and choose **STC: Import Databricks DDL…**, or run `stc import ddl <file>`. You get a new model with an object for each table, an attribute for each column and a relationship for each foreign key.

STC reads the file only. It does not connect to your database.

## An example

Save this as `lending.sql`:

<!-- run: empty -->
<!-- file: lending.sql -->
```sql
CREATE TABLE main.lending.CustMaster (
  CustNo STRING NOT NULL COMMENT 'Number printed on every letter',
  FullName STRING,
  CONSTRAINT pk_cust PRIMARY KEY (CustNo)
);

CREATE TABLE main.lending.loan (
  loan_number STRING NOT NULL,
  CustNo STRING NOT NULL,
  principal DECIMAL(18,2),
  CONSTRAINT pk_loan PRIMARY KEY (loan_number),
  CONSTRAINT fk_loan_cust FOREIGN KEY (CustNo) REFERENCES main.lending.CustMaster (CustNo)
);
```

```console
$ stc import ddl lending.sql --out lending.model.json
Imported into lending.model.json (model lending, 8 op(s)).
0 lost, 0 changed, 0 proposed, 3 harmless difference(s).
Harmless (only names or order differ): 3 renamed constraint(s).
3 table and column names kept as in the source. To let them follow the names in the model, run stc unpin "lending.model.json", or import with --unpin.
$ stc show lending.model.json
lending (lending)
obj_custmaster  CustMaster  [logical]
  att_custno  CustNo: string  key  required
  att_fullname  FullName: string
obj_loan  Loan  [logical]
  att_loan_number  Loan number: string  key  required
  att_principal  Principal: decimal
rel_custmaster_loan  obj_custmaster -[CustMaster_loan 1:N]-> obj_loan
```

Loan has no `CustNo` attribute. The relationship creates that column.

## Read the import report

- **Lost**: STC could not carry this over, such as a view.
- **Changed**: it is in the model in another form, such as an `ARRAY` column, which keeps its type but is described as a string.
- **Proposed**: STC guessed, and you should check.
- **Harmless**: only names or order differ.

In VS Code, the report is in the **STC** output channel.

## After the import

1. **Rename objects and attributes** to words people use. In VS Code, a table with [all the names](rename.md#rename-many-things-at-once) opens after the import: type the new names next to the old ones. The tables and columns get the new names too. To do it later, close the table, and click **Names** in the toolbar when you are ready.

   If you rename one thing at a time instead, table and column names that STC would not have made itself, such as `CustMaster`, are pinned, so they stay. Others, such as `loan`, change with the object. STC asks when a rename would change one: see [Rename an object or attribute](rename.md).
2. **Add missing keys.** A table without a `PRIMARY KEY` gives an object without a key, and STC warns you with [TABLE_NO_PRIMARY_KEY](../reference/problem-codes.md#table_no_primary_key). Set [**Key**](../concepts/keys.md#business-key) on the attributes.
3. **Add missing relationships.** STC makes one for each `FOREIGN KEY` in the file. If the column is already there, [use it as the foreign key](use-an-existing-attribute-as-foreign-key.md).
4. **Compile and compare.** [Compile the model](compile-ddl.md) and check the SQL against the original.

## Let the tables follow the names in the model

An import keeps the old table and column names, because your deployed tables have them. If you want new names in the database too, use the table of names in VS Code. In a terminal, add `--unpin` to the import, or run [`stc unpin`](rename.md#remove-the-pins) later. This takes a legacy schema to clean names in four commands, with [the new names in a file](rename.md#rename-many-things-at-once):

<!-- file: names.csv -->
```csv
old,new
CustMaster,Customer
CustMaster.CustNo,Customer number
CustMaster.FullName,Full name
```

```console
$ stc import ddl lending.sql --out clean.model.json --unpin
Imported into clean.model.json (model lending, 8 op(s)).
0 lost, 0 changed, 0 proposed, 3 harmless difference(s).
Harmless (only names or order differ): 3 renamed constraint(s).
1 table and 3 columns now follow the names in the model:
  CustMaster → custmaster (CustNo → custno, FullName → fullname)
  loan (CustNo → custno)
$ stc rename clean.model.json --map names.csv
Renamed 3 names from names.csv.
1 table and 3 columns renamed too:
  custmaster → customer (custno → customer_number, fullname → full_name)
  loan (custno → customer_number)
If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.
$ stc validate clean.model.json
1 file(s) valid.
$ stc compile ddl-databricks clean.model.json --out clean
Compiled 3 artifact(s) with ddl-databricks into clean.
```

Partitioning, clustering and column types stay as they were.

## Add tables to an existing model

This is in the terminal only. Tables that are already in the model are left alone:

```console
$ stc import ddl lending.sql --into lending.model.json
Imported into lending.model.json (model lending, 0 op(s)).
0 lost, 2 changed, 0 proposed, 3 harmless difference(s).
Changed:
  CustMaster: CREATE TABLE: Already in the model as CustMaster; left unchanged.
  loan: CREATE TABLE: Already in the model as Loan; left unchanged.
Harmless (only names or order differ): 3 renamed constraint(s).
```

## Import from Unity Catalog

`stc import unity-catalog` reads the tables of one schema straight from a Databricks workspace. It needs a SQL warehouse ID, and your workspace address and token in `DATABRICKS_HOST` and `DATABRICKS_TOKEN` or in `~/.databrickscfg`:

```sh
stc import unity-catalog --warehouse <id> --catalog main --schema lending
```

The rest works as above.
