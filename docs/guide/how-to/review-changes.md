# Review changes

`stc diff` shows what changed in a model, in terms of objects, attributes and tables instead of lines of JSON. The output is Markdown, so you can paste it into a pull request.

## Compare two versions

With one file, `stc diff` compares it with the last Git commit. Use `--from` for another commit, branch or tag:

```sh
stc diff product/product.model.json
stc diff product/product.model.json --from main
```

You can also give two files:

<!-- run: sample -->
```console
$ cp product/product.model.json before.model.json
$ stc set product/product.model.json "Loan.Maturity date" nullable=false
Updated nullable on Loan.Maturity date.
$ stc diff before.model.json product/product.model.json
## `product/product.model.json` (Product)

Logical: 1 changed · physical: 1 changed

### Objects

#### object **Loan** (`obj_loan`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| attribute **Maturity date** (`att_maturity_date`) | changed | `/nullable` | (none) | `false` |

### Physical (generated)

_Generated from the logical model; review the changes above first._

#### table **loan** (`tbl_loan`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| column **maturity\_date** (`col_loan__maturity_date`) | changed | `/nullable` | `true` | `false` |
```

## Check models in CI

These two commands fail (exit code 1) if a model has errors or its tables are out of date:

```console
$ stc validate --registry --strict
4 file(s) valid.
$ stc physicalize --registry --check
customer/customer.model.json: up to date
product/product.model.json: up to date
reference/reference.model.json: up to date
```

`--strict` also fails on a file that is not in STC's standard layout, for example after an edit by hand. `stc physicalize` puts it right.

Every command takes `--json` for output that scripts can read. The exit codes are 0 for success, 1 for problems in the model, 2 for a wrong command, and 3 for a file that could not be read or written.

## Merge two people's changes

Git merges line by line, which can break a model. STC can merge by object and attribute instead. Each person sets this up once for each clone:

```sh
git config merge.stc.driver "stc merge %O %A %B --path %P"
```

`stc init` adds the matching line, `*.model.json merge=stc`, to `.gitattributes`. Commit that file. For the driver to work, `stc` must be a command that Git can run. A shell alias is not enough, so put the full `node …/bin.js` command in the setting if you use one.

If two people changed the same field in different ways, STC keeps yours and reports [MERGE_CONFLICT](../reference/problem-codes.md#merge_conflict).
