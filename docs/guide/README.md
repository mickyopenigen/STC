# STC user guide

STC lets you describe your data platform as a model: the things you keep data about, their attributes, and how they link. STC then generates the tables, keys and Databricks DDL from it.

You can work on a drawing (the canvas, in VS Code) or in a terminal (the `stc` command). Both change the same file, so you can mix them. If you are new, start with [Getting started](getting-started.md).

## What do you want to do?

| I want to | Go to |
| --- | --- |
| Build a first model, or try the sample | [Getting started](getting-started.md) |
| Start from tables I already have | [Import Databricks DDL](how-to/import-ddl.md) |
| Link two objects | [Link two objects](how-to/link-two-objects.md) |
| Use a column I already have as the foreign key | [Use an existing attribute as the foreign key](how-to/use-an-existing-attribute-as-foreign-key.md) |
| Join on the business key instead of the `_sk` column | [Join on the business key](how-to/join-on-the-business-key.md) |
| Give a table a generated key | [Add a surrogate key](how-to/add-a-surrogate-key.md) |
| Model kinds of account, customer or product | [Model kinds of a thing](how-to/model-kinds.md) |
| See which values a column allows | [See a code list's values](how-to/see-code-list-values.md) |
| Get the SQL for my tables | [Compile Databricks DDL](how-to/compile-ddl.md) |
| Change tables that are already deployed | [Update deployed tables](how-to/update-deployed-tables.md) |
| Clear something in the Problems list | [Fix a reported problem](how-to/fix-a-problem.md) |
| Rename something but keep the table name | [Rename an object or attribute](how-to/rename.md) |
| Review, check or merge model changes | [Review changes](how-to/review-changes.md) |

## Concepts

- [Models and layers](concepts/models-and-layers.md): what is in a model file, and why you never edit the tables themselves.
- [Objects and attributes](concepts/objects-and-attributes.md): the boxes, their rows, and the types you can use.
- [Keys](concepts/keys.md): primary, business and surrogate keys, and why some tables have an `_sk` column.
- [Relationships and foreign keys](concepts/relationships.md): which table holds the foreign key, and when it can be empty.
- [History](concepts/history.md): keep every version of a row, and join tables that do.
- [Kinds](concepts/kinds.md): one thing that comes in several kinds (subtypes), in one table or several.
- [Code lists](concepts/code-lists.md): the values an attribute allows.
- [Working with several models](concepts/multiple-models.md): the registry, imports, and links between models.
- [Diagrams, layout and tags](concepts/diagrams.md): arrange a model, and show part of it.

## Reference

- [Object options](reference/object-options.md): every setting that shapes a table.
- [Relationship options](reference/relationship-options.md): every setting that shapes a foreign key or link table.
- [Problem codes](reference/problem-codes.md): every problem STC reports, what it means and how to fix it.

`stc --help` lists the commands, and `stc <command> --help` shows the options of one.
