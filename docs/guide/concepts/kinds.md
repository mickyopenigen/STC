# Kinds

Use kinds (subtypes) when one thing comes in several sorts that share most facts but not all. A savings account and a current account are both accounts, but only the savings account has a notice period. Model Account once, and make the others a kind of Account.

To set this up, follow [Model kinds of a thing](../how-to/model-kinds.md).

## What a kind shares

- A kind uses the key of the object it is a kind of. Do not give it a key of its own.
- Shared attributes stay on the general object (supertype). Put only the extra ones on the kind.
- A relationship to the general object covers every kind. A relationship to a kind covers that kind only.
- A kind can have kinds of its own.

## One table or several

You choose how the kinds are stored, on the general object: **Advanced**, **Physicalization**, **Pattern**.

| Pattern | Tables | Good when |
| --- | --- | --- |
| **Store kinds as: a table per kind** | The general table, plus one table for each kind with its extra columns. The kind's key is also a foreign key to the general table | Kinds have many columns of their own, or other tables link to one kind |
| **Store kinds as: one table for all kinds** | One table with every column, and a column that says which kind the row is | Kinds differ by a few columns, and people query them together |

You get a table per kind unless you choose otherwise, and you can switch at any time. A table per kind needs a [key](keys.md) on the general object.

The pattern **1:1** on an object that has kinds keeps its table and theirs apart: the kinds do not get its key, and nothing links the tables. Each kind then needs attributes of its own.

With one table, the extra columns can always be empty, because they apply to some rows only. The column that names the kind is called after the object, such as `account_type`. Change it with [Kind column name](../reference/object-options.md#kind-column-name).

## Kinds or a code list?

If the sorts differ only by a label, and have no attributes or links of their own, you do not need kinds. Use an attribute with a [code list](code-lists.md), as the sample does for a loan's product type.

## Kinds and history

Set **Keep history** on the general object. With a table per kind, each kind can also keep its own history. With one table for all kinds, the setting on the general object covers them all, and one on a kind is ignored.
