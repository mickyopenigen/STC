# Getting started

Pick the start that fits you:

- [Build a model on the canvas](#build-a-model-on-the-canvas), from nothing, in about ten steps.
- [Start from tables you have](#start-from-tables-you-have), by importing their Databricks DDL.
- [Open the sample](#open-the-sample), to look around a finished model.
- [Build a model in the terminal](#build-a-model-in-the-terminal), without VS Code.

## Install

STC is not in the VS Code Marketplace or on npm yet, so you build it from source. You need Git, Node.js 22.12 or later, and pnpm.

```sh
git clone https://github.com/mickyopenigen/STC.git stc
cd stc
pnpm install
pnpm -r build
```

To use the canvas, start VS Code with the extension loaded and your own folder open:

```sh
code --extensionDevelopmentPath="$PWD/packages/vscode" ~/my-models
```

To use the `stc` command, point an alias at the build. Run this in the `stc` folder, or put the full path in your shell's startup file:

```sh
alias stc="node $PWD/packages/cli/dist/bin.js"
```

## Build a model on the canvas

You will model customers and their loans, and end with two tables.

1. Open the Command Palette (Ctrl+Shift+P, or Cmd+Shift+P on a Mac) and run **STC: New Model**. In an empty folder you can also press **New Model** in the Explorer. The folder's name is suggested; type `Lending` as the model name. The file `lending.model.json` opens on the canvas.
2. Check that **Logical** is chosen at the top. **Conceptual** is for sketching names only. See [the three layers](concepts/models-and-layers.md#the-three-layers).
3. Press **Add object**, type `Customer` and press Enter. The new box waits for its first attribute.
4. Type `Customer number*: string` and press Enter. The `*` makes it the key.
5. Type `Full name: string` and press Enter. Press Escape when you are done.
6. Add the object `Loan` the same way, with `Loan number*: string` and `Principal: decimal`.
7. Point at the Customer box. Drag from the dot on its right edge onto the Loan box. The object you start from is the "one" side; the object you drop on is the "many" side, and it gets the foreign key.
8. Read the sentence in the box that appears: "Each Customer has zero or more Loan; each Loan belongs to exactly one Customer." If it is the wrong way round, press **Swap direction**.
9. Choose **Physical**. You see the tables `customer` and `loan`. `loan` has a `customer_number` column that you did not add: STC generated the foreign key from the relationship.
10. Run **STC: Compile Databricks DDL…** from the Command Palette and choose **Compile to a folder…**. STC writes the SQL there and opens `deploy.sql`.

The canvas saves the file after every change. Ctrl+Z undoes the last one.

Next: [link more objects](how-to/link-two-objects.md), [keep history](concepts/history.md) or [arrange the diagram](concepts/diagrams.md).

## Start from tables you have

1. Save the `CREATE TABLE` statements in a `.sql` file. In Databricks, `SHOW CREATE TABLE` prints the statement for one table.
2. In VS Code, right-click the file in the Explorer and choose **STC: Import Databricks DDL…**.
3. Choose where to save the new model. It opens on the canvas, with an object for each table and a relationship for each foreign key.

[Import Databricks DDL](how-to/import-ddl.md) covers what is carried over, the terminal command, and what to do next.

## Open the sample

Run **STC: Open the Sample…** and choose a folder. STC copies a small retail-lending example into a new `stc-sample` folder there and opens its Product model. The copy is yours to change.

It has three models: Customer, Product and Reference. Most examples in this guide use it.

## Build a model in the terminal

This makes the same model as the canvas steps above.

<!-- run: empty -->
```console
$ stc init Lending
Created lending.model.json (model lending).
$ stc add entity lending.model.json Customer
Added obj_customer.
lending.model.json
  warning TABLE_NO_COLUMNS /objects/0: obj_customer has no attributes, so its table would have no columns.
    fix: Add an attribute to obj_customer, or if obj_customer is a kind of another object, set its supertype.
$ stc add attribute lending.model.json "Customer number" --object obj_customer --logical-type string
Added att_customer_number.
$ stc set lending.model.json "Customer number" keyRole=primary nullable=false
Updated keyRole, nullable on Customer.Customer number.
$ stc add attribute lending.model.json "Full name" --object obj_customer --logical-type string
Added att_full_name.
$ stc add entity lending.model.json Loan
Added obj_loan.
lending.model.json
  warning TABLE_NO_COLUMNS /objects/1: obj_loan has no attributes, so its table would have no columns.
    fix: Add an attribute to obj_loan, or if obj_loan is a kind of another object, set its supertype.
$ stc add attribute lending.model.json "Loan number" --object obj_loan --logical-type string
Added att_loan_number.
$ stc set lending.model.json "Loan number" keyRole=primary nullable=false
Updated keyRole, nullable on Loan.Loan number.
$ stc add attribute lending.model.json Principal --object obj_loan --logical-type decimal --precision 18 --scale 2
Added att_principal.
$ stc add rel lending.model.json "Customer loans" --from obj_customer --to obj_loan --cardinality 1:N
Added rel_customer_loans.
$ stc set lending.model.json "Customer loans" toOptional=false
Updated toOptional on Customer loans.
```

The warnings after `stc add entity` go away when the object gets its first attribute: a table needs at least one column. The change is saved either way.

`toOptional=false` says that every loan has a customer. Look at the result, then compile it:

```console
$ stc show lending.model.json
Lending (lending)
obj_customer  Customer  [logical]
  att_customer_number  Customer number: string  key  required
  att_full_name  Full name: string
obj_loan  Loan  [logical]
  att_loan_number  Loan number: string  key  required
  att_principal  Principal: decimal
rel_customer_loans  obj_customer -[Customer loans 1:N]-> obj_loan
$ stc compile ddl-databricks lending.model.json --out sql
Compiled 3 artifact(s) with ddl-databricks into sql.
$ cat sql/deploy.sql
-- Generated by STC ddl-databricks 0.1.0 from model 'lending'. Do not edit; change the model and recompile.

CREATE TABLE `main`.`lending`.`customer` (
  `customer_number` STRING NOT NULL,
  `full_name` STRING,
  CONSTRAINT `customer_pk` PRIMARY KEY (`customer_number`)
)
USING DELTA;

CREATE TABLE `main`.`lending`.`loan` (
  `loan_number` STRING NOT NULL,
  `customer_number` STRING NOT NULL,
  `principal` DECIMAL(18,2),
  CONSTRAINT `loan_pk` PRIMARY KEY (`loan_number`)
)
USING DELTA;

ALTER TABLE `main`.`lending`.`loan` ADD CONSTRAINT `loan_customer_number_fk` FOREIGN KEY (`customer_number`) REFERENCES `main`.`lending`.`customer` (`customer_number`);
```

Commands take the model file first. Most accept a name (`"Customer loans"`) or an ID (`rel_customer_loans`); options such as `--object` and `--from` take an ID. `stc show` lists both.
