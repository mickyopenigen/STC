# Link two objects

Drag from the parent (the "one" side) onto the child (the "many" side). STC adds the foreign key column to the child for you.

## On the canvas

1. Choose **Logical**.
2. Point at the parent, such as Account. Drag from the dot on its right edge onto the child, such as Loan.
3. Read the sentence in the box that appears: "Each Account has zero or more Loan; each Loan belongs to exactly one Account."
4. If it is the wrong way round, press **Swap direction**.
5. If the child is only identified together with its parent, such as an instalment of a loan, tick [**Part of Instalment's key**](../concepts/relationships.md#part-of-the-childs-key). The box names your own child object.

Without dragging: open the child, type the parent's name under **Relationships** ("Loan references") and press **Add relationship**.

## Change how many

Double-click the line. In the sentence at the top, choose for each side:

- **exactly one**: the foreign key must be filled in.
- **at most one**: the foreign key can be empty.
- **zero or more** or **one or more** in both halves: many to many, with a link table.

Give the relationship a **Name** that says what it means, such as "Settlement account". Link table names come from it.

## In a terminal

`--from` is the parent and `--to` is the child. Both take IDs.

<!-- run: sample -->
```console
$ stc add rel product/product.model.json "Settlement account" --from obj_account --to obj_loan --cardinality 1:N
Added rel_settlement_account.
$ stc set product/product.model.json "Settlement account" toOptional=true
Updated toOptional on Settlement account.
```

`toOptional=true` means at most one parent, `false` means exactly one. For many to many, use `--cardinality M:N`.

## See the result

Choose **Physical**, or open the relationship and read **Keys**. It names the object that holds the foreign key and lists the columns.

## Related

- [Which table holds the foreign key?](../concepts/relationships.md#which-table-holds-the-foreign-key)
- [Use an existing attribute as the foreign key](use-an-existing-attribute-as-foreign-key.md)
- [Link objects in two models](../concepts/multiple-models.md#link-objects-in-two-models)
