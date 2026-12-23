# Models and layers

A model is one file, `<name>.model.json`. You describe objects, attributes and relationships in it. STC generates the tables from that description, and you never edit the tables directly.

## The three layers

The switch at the top of the canvas shows one layer at a time.

| Layer | What it shows | Who changes it |
| --- | --- | --- |
| **Conceptual** | The main things and how they link. Names only, no attributes. | You |
| **Logical** | Objects with attributes, types and keys. | You |
| **Physical** | Tables, columns, primary keys and foreign keys. | STC, from the logical layer |

An object can be on the conceptual layer, the logical layer or both. A new object goes on the layer you are looking at. To put it on the other one too, open the object and tick **Layers**.

Only logical objects become tables. If the **Physical** view is empty, your objects are probably on **Conceptual** only.

## Why I cannot edit a table

Tables are generated, so an edit to one would be lost the next time STC runs. Change what the table comes from instead. On **Physical**, point at a table or column: the note lists what it is **Driven by**.

| To change | Edit |
| --- | --- |
| A table or column name | [The object or attribute name, or a pinned name](../how-to/rename.md) |
| A column's type | The attribute's **Type**, or a [column override](../reference/object-options.md#column-overrides) |
| A foreign key column | [The relationship](relationships.md) |
| The `_sk` column | [The surrogate key](keys.md#surrogate-key) |
| Partitioning, clustering, table properties | [Object options](../reference/object-options.md) |

## When tables are regenerated

The canvas, `stc apply`, `stc add`, `stc set` and `stc rename` regenerate the tables with every change. You only need to do it yourself after editing the file as text, or after changing another model that this one links to:

<!-- run: sample -->
```console
$ stc physicalize product/product.model.json
product/product.model.json: up to date
$ stc physicalize --registry
customer/customer.model.json: up to date
product/product.model.json: up to date
reference/reference.model.json: up to date
```

`--registry` does it for every model listed in `registry.json`. In VS Code, run **STC: Physicalize**.

If the tables in the file do not match the model, STC reports [PHYSICAL_DRIFT](../reference/problem-codes.md#physical_drift).

## The model file

The file is JSON with a fixed order and layout, so a small change to the model is a small change in Git. Every item has an ID, such as `obj_loan`. The ID is made from the first name and never changes, even when you rename the item. References and comparisons use IDs, which is why a rename is never seen as a delete and an add.

To read or edit the file, run **STC: Reopen as Text**. The text editor checks it and suggests fields as you type. `stc show` prints a short outline:

```console
$ stc show product/product.model.json
Product (product)
imports from reference: vvl_currency, vvl_product_type
obj_account  Account  [logical]
  att_account_number  Account number: string  key  required
  att_opened_on  Opened on: date  required
  att_currency  Currency: string  required  values reference:vvl_currency
obj_loan  Loan  [logical]
  att_loan_id  Loan id: uuid  key  required
  att_product_type  Product type: string  required  values reference:vvl_product_type
  att_principal  Principal: decimal  required
  att_interest_rate  Interest rate: decimal
  att_maturity_date  Maturity date: date
rel_account_loans  obj_account -[Account loans 1:N]-> obj_loan
```

## Model settings

Settings apply to every table in the model: naming rules, default keys, extra columns and where the tables go. They live under `settings` in the file. Leave out what you do not need.

The catalog, schema and CHECK constraint settings can be changed when you [compile](../how-to/compile-ddl.md). For the others, run **STC: Reopen as Text**, edit `settings`, then run **STC: Physicalize**, or `stc physicalize` in a terminal.

This model uses most of them:

<!-- run: empty -->
<!-- file: lending.model.json -->
```json
{
  "$schema": "https://schemas.stc.invalid/model.schema.v1.json",
  "formatVersion": "1.13",
  "model": { "id": "lending", "name": "Lending" },
  "settings": {
    "namingStandard": {
      "case": "snake",
      "maxLength": 60,
      "abbreviations": [{ "word": "number", "abbreviation": "no" }],
      "tablePrefix": "lnd_"
    },
    "surrogateKey": { "strategy": "identity" },
    "fkReferences": "surrogateKey",
    "auditColumns": [{ "name": "loaded_at", "logicalType": "timestamp" }],
    "scd2": { "validFrom": "effective_from", "validTo": "effective_to" },
    "typeMapping": { "databricks": { "integer": "BIGINT" } },
    "diagnostics": { "SCD2_FK_BUSINESS_KEY": "off" },
    "ddl": { "catalog": "dev", "schema": "lending", "checks": true }
  },
  "imports": [],
  "vvls": [],
  "objects": [
    {
      "id": "obj_loan",
      "name": "Loan",
      "layers": ["logical"],
      "attributes": [
        { "id": "att_loan_number", "name": "Loan number", "logicalType": "string", "keyRole": "primary", "nullable": false },
        { "id": "att_term_months", "name": "Term months", "logicalType": "integer" }
      ],
      "physicalization": { "pattern": "1:1", "history": "scd2" }
    }
  ],
  "relationships": [],
  "physical": [],
  "diagrams": []
}
```

```console
$ stc physicalize lending.model.json
lending.model.json: regenerated
$ stc compile ddl-databricks lending.model.json --out sql
Compiled 2 artifact(s) with ddl-databricks into sql.
$ cat sql/tables/lnd_loan.sql
-- Generated by STC ddl-databricks 0.1.0 from model 'lending', table tbl_loan. Do not edit; change the model and recompile.

CREATE TABLE `dev`.`lending`.`lnd_loan` (
  `loan_sk` BIGINT NOT NULL,
  `loan_no` STRING NOT NULL,
  `term_months` BIGINT,
  `effective_from` TIMESTAMP NOT NULL,
  `effective_to` TIMESTAMP,
  `is_current` BOOLEAN NOT NULL,
  `loaded_at` TIMESTAMP_NTZ NOT NULL,
  CONSTRAINT `lnd_loan_pk` PRIMARY KEY (`loan_sk`)
)
USING DELTA;
```

| Setting | What it does | Default |
| --- | --- | --- |
| `namingStandard` | How table and column names are made: `case` (`snake`, `camel`, `pascal`, `upper_snake`), `maxLength`, `abbreviations`, `reservedWords`, `tablePrefix`, `tableSuffix` | snake case |
| `surrogateKey` | The surrogate key for every table: `identity` (a number), `uuid`, `hash` or `none`. [Your load fills it](../how-to/add-a-surrogate-key.md#fill-the-column) | A number on tables that keep history, none on the others |
| `fkReferences` | What foreign keys point to: `surrogateKey` or `businessKey` | The surrogate key when the parent has one |
| `auditColumns` | Extra columns on every table | None |
| `scd2` | Names of the history columns | `valid_from`, `valid_to`, `is_current` |
| `typeMapping` | The Databricks type for a logical type | [The type table](objects-and-attributes.md#types) |
| `diagnostics` | Per problem code: `off`, `warning` or `error`. Works for warnings only | Every warning on |
| `ddl` | Catalog, schema, and whether to write CHECK constraints | `main`, the model ID, on |
| `tags` | The tags objects may use. Others get a warning | Any tag |

An object or relationship can override the key, foreign key, audit and history settings for itself. See [Object options](../reference/object-options.md) and [Relationship options](../reference/relationship-options.md).
