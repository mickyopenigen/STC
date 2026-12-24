# Keys

A key says which attributes identify one row. You choose the business key. STC can add a surrogate key, the `_sk` column, when a table needs one.

## Business key

The business key (primary key) is the attribute, or set of attributes, that identifies the thing in real life: a loan number, a customer number.

On the canvas, open the attribute and set **Key** to **Primary (business key)**, or type a `*` after the name when you add it. In a terminal:

<!-- run: sample -->
```console
$ stc add entity product/product.model.json Fee
Added obj_fee.
product/product.model.json
  warning TABLE_NO_COLUMNS /objects/1: obj_fee has no attributes, so its table would have no columns.
    fix: Add an attribute to obj_fee, or if obj_fee is a kind of another object, set its supertype.
$ stc add attribute product/product.model.json "Fee code" --object obj_fee --logical-type string
Added att_fee_code.
$ stc set product/product.model.json "Fee.Fee code" keyRole=primary nullable=false
Updated keyRole, nullable on Fee.Fee code.
```

There is no separate "business key" setting. The attributes marked primary are the business key. Unless the table has a surrogate key, they are also the table's `PRIMARY KEY`.

### More than one key attribute

Mark every attribute that is needed (a composite key). For example, a repayment may be identified by its loan and an instalment number. A foreign key to that table then gets one column for each key attribute.

If part of the key comes from another object, do not add that attribute yourself. Link the objects and tick [**Part of the child's key**](relationships.md#part-of-the-childs-key).

### Alternate key

Use **Alternate** for another attribute that also identifies the row, such as a customer's tax number. It is recorded in the model, and `deploy.sql` lists it as a rule the tables do not enforce. It does not change the table's primary key or its foreign keys.

## A table with no key

If nothing is marked primary and the table has no surrogate key, the table has no `PRIMARY KEY`. STC still generates it, and warns you with [TABLE_NO_PRIMARY_KEY](../reference/problem-codes.md#table_no_primary_key): nothing tells one row from another, so a load that runs twice can store the same row twice.

Mark the attributes that identify a row, or press one of the fixes under the warning. If your model has tables that need no key, such as a raw log, [turn the warning off](../how-to/fix-a-problem.md#turn-a-warning-off) for that model.

## Surrogate key

A surrogate key is an extra column that holds a number, a UUID or a hash instead of a real-life identifier. It is named after the object, such as `customer_sk`, and has no meaning outside the platform.

STC adds one in two cases:

- The object [keeps history](history.md). The table then has several rows for each customer number, so the customer number alone no longer identifies a row.
- You ask for one, on the object or in the [model settings](models-and-layers.md#model-settings). See [Add a surrogate key](../how-to/add-a-surrogate-key.md).

When a table has a surrogate key, it is the `PRIMARY KEY`. The business key stays as ordinary columns, and foreign keys point to the surrogate key.

STC creates the column. Neither STC nor the database fills it: [your load writes the value](../how-to/add-a-surrogate-key.md#fill-the-column).

## Why does this table have an _sk column nothing uses?

Because the table keeps history, or the model asks for surrogate keys, and no other table references it yet. On **Physical**, point at the column's **PK** tag: it says **Not referenced by any table yet**.

It is still the table's primary key. If you do not want it, open the object, then **Advanced**, then **Physicalization**, and set the surrogate key's **Key kind** to **None**. A table that keeps history is then keyed by the business key plus `valid_from`, and STC warns you with [SCD2_NO_SURROGATE](../reference/problem-codes.md#scd2_no_surrogate).

The other way to get an unused `_sk` column is a relationship set to use the [business key](../how-to/join-on-the-business-key.md).

## Key icons on the canvas

| Icon | Meaning |
| --- | --- |
| A key | Primary key |
| A 1 in a ring | Alternate key |
| An arrow | Foreign key |

An attribute or column that is both primary and foreign shows the key and the arrow. Point at an icon to read its name.

## Which key does a foreign key use?

| The parent table has | The child gets |
| --- | --- |
| A business key only | A column for each business key attribute |
| A surrogate key | The `_sk` column |
| A surrogate key, but the relationship is set to **Business key** | A column for each business key attribute |

To see it, open the relationship and read **Keys**, or look at the **FK** tags on **Physical**.
