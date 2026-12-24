# Objects and attributes

An object (entity) is a thing you keep data about, such as a Loan. Its attributes are the facts you keep, such as the principal. By default each object becomes one table and each attribute one column.

## Add an object

Press **Add object**, type the name and press Enter. Use the singular, everyday name: `Loan`, not `loans` or `tbl_loan`. STC makes the table name from it.

Double-click the object to open its properties. You can also select it and press Enter, or press its **⋯** button. A single click only selects it. Hold Shift and click to select several, then press **Change together** to change what kind of thing they are, or whether they keep history, for all of them. In a terminal:

<!-- run: sample -->
```console
$ stc add entity product/product.model.json Repayment
Added obj_repayment.
product/product.model.json
  warning TABLE_NO_COLUMNS /objects/2: obj_repayment has no attributes, so its table would have no columns.
    fix: Add an attribute to obj_repayment, or if obj_repayment is a kind of another object, set its supertype.
```

The warning means what it says: a table needs at least one column. The object is saved, and the warning goes away when you add its first attribute. You cannot compile the model until then.

## Add attributes

A new object is ready for its first attribute. On any other, press **+ Add attribute** on the box, or select the box and press A.

Type the name, press Tab to choose a type, and press Enter. The next row opens, so you can keep typing. Press Escape when you are done.

You can also give the type and the key with the name:

| You type | You get |
| --- | --- |
| `Paid on: date` | A date |
| `Amount: decimal` | A decimal with 18 digits, 2 after the point |
| `Reference: string(35)` | Text of up to 35 characters |
| `Repayment number*: integer` | A whole number that is the key |

To add several at once, paste a list with one attribute on each line, or press Shift+Enter between them. Then press Enter. In a terminal:

```console
$ stc add attribute product/product.model.json "Paid on" --object obj_repayment --logical-type date
Added att_paid_on.
$ stc add attribute product/product.model.json Amount --object obj_repayment --logical-type decimal --precision 18 --scale 2
Added att_amount.
$ stc set product/product.model.json Repayment.Amount nullable=false description="Amount received, in the account's currency."
Updated nullable, description on Repayment.Amount.
$ stc show product/product.model.json --object obj_repayment
obj_repayment  Repayment  [logical]
  att_paid_on  Paid on: date
  att_amount  Amount: decimal  required
```

You do not need to add foreign key columns. A [relationship](relationships.md) adds them.

## Change the order

Drag an attribute up or down on the box. With the keyboard, move to the attribute with Tab and press Alt+Up or Alt+Down.

## Types

| Logical type | Databricks type | Notes |
| --- | --- | --- |
| `string` | `STRING` | **Length** is kept in the model only |
| `integer` | `INT` | |
| `bigint` | `BIGINT` | |
| `decimal` | `DECIMAL(p,s)` | Set **Precision** and **Scale** |
| `boolean` | `BOOLEAN` | |
| `date` | `DATE` | |
| `timestamp` | `TIMESTAMP_NTZ` | No time zone |
| `timestamp_tz` | `TIMESTAMP` | A point in time |
| `binary` | `BINARY` | |
| `uuid` | `STRING` | |

To use another type for one column, set a [column override](../reference/object-options.md#column-overrides). To change a type everywhere, use the `typeMapping` [setting](models-and-layers.md#model-settings).

## What the attribute fields do

Double-click an attribute to open it.

- **Required**: tick it to make the column `NOT NULL`. The canvas shows a `*` after the name. A key attribute is always required.
- **Unique**: tick it when no two rows may have the same value.
- **Key**: see [Keys](keys.md).
- **Code list**: the values the attribute allows. See [Code lists](code-lists.md).
- **Min** and **Max**: become a CHECK constraint in the DDL.
- **Description**: becomes the column comment.
- **Business name**, **Synonyms**, **Classification**, **Owner**, **Steward** and **Source lineage**: notes for people. They do not change the table.

## How one object becomes a table

An object needs nothing else to get a table. To change how the table is made, open the object, then **Advanced**, then **Physicalization**, and choose a **Pattern**. `1:1` means one table for this object. It has nothing to do with one-to-one relationships. The options for names, columns and clustering appear once a pattern is set. The surrogate key and **Keep history** need no pattern: they are at the top, next to the object's key.
