# @stc/cli: the `stc` binary

`stc` is a thin I/O shell over `@stc/core`. Every command reads files through a `Host`, calls a pure core
workflow, and writes only after validation passes (temp file in the same directory, fsync, rename).
The examples use the fictional retail-lending fixture in `test/fixtures/lending/`.

## Conventions

- **Exit codes:** `0` ok, `1` validation failure, `2` usage error (bad arguments or input), `3` I/O error.
- **`--json`** on every command prints one envelope (`stc schema cli-result`), written by the canonical
  serializer: `{ ok, exitCode, data?, diagnostics, writes }`. Paths are relative to the working directory, with `/`.
- **Diagnostics** carry `code`, `severity`, `path` (JSON pointer), `objectId`, `message`, and `opIndex` (apply) and
  `file` where they apply. Codes come from core's catalogue, plus two shell codes: `CLI_USAGE` (exit 2) and `CLI_IO` (exit 3).
  Most also carry a `hint` (the specific remedy) and some carry `fixes`: `[{ title, ops, physicalize? }]`, an op batch
  for that file that clears the diagnostic (run `stc physicalize` after it when `physicalize` is set; `"required"` means the fix is only good if that succeeds). A fix for an
  `OP_*` code includes the failing op and replaces it in its batch. `stc explain <CODE>` prints the long form.
- **Human diagnostics** are grouped by file: `severity CODE path (op n): message`, then an indented `fix:` line (the
  hint, else the code's generic fix). More than three warnings of one code in a file print as one item with the first three; `--json` lists every one.
- **Registry:** `--registry <path>` names `registry.json`; a bare `--registry` finds it by walking up from the file
  (or the cwd). `apply`, `add`, `rename` and `set` always check a model against the `registry.json` found by walking up, if there is one.
- Human output goes to stdout on success and stderr on failure.

## Commands

### `stc init <name> [--dir <dir>]`

Creates `<dir>/<slug>.model.json`, an empty canonical model. Refuses (exit 2) to overwrite an existing file.
It also adds the merge-driver lines (`*.model.json merge=stc`, `*.ontology.json merge=stc`) to `.gitattributes`
at the Git repo root (or in `<dir>` outside a repo), once; see `stc merge` below.

```json
$ stc init "Loan Book" --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "file": "loan_book.model.json",
    "modelId": "loan_book"
  },
  "diagnostics": [],
  "writes": [
    "loan_book.model.json",
    ".gitattributes"
  ]
}
```

### `stc validate [file] [--registry [path]] [--strict]`

Validates a model, registry (`registry.json`) or ontology (`*.ontology.json`) file. Without `--registry`,
cross-model refs are `REF_CROSS_UNCHECKED` warnings; with it they must resolve. With `--registry` and no file,
it validates the registry and every file it registers. `FMT_NOT_CANONICAL` is a warning, or an error with `--strict`.

```json
$ stc validate --registry --json      # customer's diagram points at product:obj_gone
{
  "ok": false,
  "exitCode": 1,
  "data": {
    "files": [
      "registry.json",
      "customer/customer.model.json",
      "product/product.model.json",
      "reference/reference.model.json"
    ]
  },
  "diagnostics": [
    {
      "code": "REF_CROSS_UNRESOLVED",
      "file": "customer/customer.model.json",
      "hint": "Point it at an element product has.",
      "message": "product:obj_gone does not resolve: model product has no obj_gone.",
      "objectId": "dgm_main",
      "path": "/diagrams/0/nodes/1/ref",
      "severity": "error"
    }
  ],
  "writes": []
}
```

Without `--json`, the same run prints each file once, with a `fix:` line under every diagnostic:

```text
$ stc validate customer/customer.model.json --registry      # a physical column was renamed by hand
customer/customer.model.json
  error PHYSICAL_DRIFT /physical/0/columns/1/name: col_customer__preferred_currency is changed (/name).
    fix: Run stc physicalize; physical is generated, so hand edits are overwritten.
```

### `stc show <file> [--logical] [--object <id>]`

Prints a model (`data.model`) or one object (`data.object`). An unknown `--object` is a usage error.

`--logical` prints the logical model view: `data.model` without the generated `physical` section and the `diagrams` layout, which no agent may edit (D23) and which make up most of a large model. With `--object` it changes nothing.

When to use which (agents): use `stc show <file> --logical --json` to read the model you are about to edit with `stc apply` or `stc add`: it holds every ID and field an op can target. Use `stc context` (P2) to answer a business question about the data: it returns the Noosphere terms, rules and join paths, not the model's structure.

The human outline lists the imports and code lists, then each object with plain-language markers: `kind of <supertype>`, `history <type>`, and per attribute `key`, `alternate key`, `required`, `values <code list>` and `foreign key of <rel>`. A relationship whose foreign key is in the child's key ends with
`part of <child>'s key`, or `partly part of …` when only some of its columns are.

```
$ stc show customer/customer.model.json
Customer (customer)
imports from reference: vvl_currency
obj_customer  Customer  [logical]
  att_customer_id  Customer id: bigint  key
  att_preferred_currency  Preferred currency: string  values reference:vvl_currency
```

```json
$ stc show product/product.model.json --logical --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "model": {
      "$schema": "https://schemas.stc.invalid/model.schema.v1.json",
      "formatVersion": "1.0",
      "imports": [],
      "model": {
        "id": "product",
        "name": "Product"
      },
      "objects": [
        {
          "attributes": [
            {
              "id": "att_account_id",
              "keyRole": "primary",
              "logicalType": "bigint",
              "name": "Account id"
            }
          ],
          "id": "obj_account",
          "layers": [
            "logical"
          ],
          "name": "Account"
        }
      ],
      "relationships": [],
      "settings": {},
      "vvls": []
    }
  },
  "diagnostics": [],
  "writes": []
}
```

```json
$ stc show product/product.model.json --object obj_account --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "object": {
      "attributes": [
        {
          "id": "att_account_id",
          "keyRole": "primary",
          "logicalType": "bigint",
          "name": "Account id"
        }
      ],
      "id": "obj_account",
      "layers": [
        "logical"
      ],
      "name": "Account"
    }
  },
  "diagnostics": [],
  "writes": []
}
```

### `stc apply <file> <ops.json|-> [--dry-run] [--no-physicalize]`

`stc apply --help` has worked examples and lists every op with its fields.

Applies a JSON op batch (`stc schema ops`) to a model or registry, all or nothing. On success `data` has the
ops as applied (with assigned IDs) and their exact `inverse`. On failure nothing is written and each
diagnostic names the failing op's `opIndex`. `--dry-run` does everything except the write.
On a model file the edit also re-physicalizes in the same write (D73), like the VS Code editor: owned cross-model
links come from the `registry.json` found by walking up, and batches of only diagram ops or tag-only `updateObject`s
skip it. `data.physicalized` says whether the physical section was regenerated and `data.physicalChanges` lists
its changes (also under `--dry-run`). If physicalization refuses (e.g. `FK_ATTRIBUTE_INVALID` mid-refactor), the
logical edit is still written, the previous physical section stays, the refusal comes back as warnings with
`physicalized: false`, and the exit code is 0; `stc validate` then reports the drift. `--no-physicalize` leaves the
physical section untouched. `stc add` re-physicalizes the same way.
`-` reads the batch from stdin (no temp file); a JSON parse error then has `file: "<stdin>"`. In the command layer
`ApplyInput.ops` may also be the op array itself; that is how `stc mcp` passes it, and `-` there is a usage error
(exit 2), since stdin is the protocol channel.
`addObject { id?, name, layers, fields?, attributes?, physicalization? }` creates an object with its attributes
(`{ id?, name, logicalType, fields? }`, IDs assigned in array order) and physicalization in one op whose inverse is one
`removeObject` (D72).
Diagrams are created, renamed and removed with `addDiagram { id?, name, nodes?, tags? }`, `updateDiagram { id, set?: { name?, tags? }, unset?: ["tags"] }`
and `removeDiagram { id }`; node positions change with `setLayout`. A diagram's `tags` filter shows the objects carrying any
of those tags (D66); tag objects with `updateObject { id, set: { tags } }`. With `settings.tags` declared, an object tag
outside it is the warning `TAG_UNDECLARED`.
`updateSettings { set?: { ddl: { catalog?, schema?, checks? } }, unset?: ["ddl"] }` sets where the DDL puts the model's
tables and whether it has CHECK constraints (D74); `set.ddl` replaces the whole setting.

```json
$ stc apply product/product.model.json - --json --dry-run <<'EOF'
[{ "op": "addObject", "name": "Branch", "layers": ["logical"] }]
EOF
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "id": "obj_branch",
        "layers": [
          "logical"
        ],
        "name": "Branch",
        "op": "addObject"
      }
    ],
    "changed": true,
    "dryRun": true,
    "inverse": [
      {
        "id": "obj_branch",
        "op": "removeObject"
      }
    ],
    "physicalChanges": [
      {
        "entity": "physicalObject",
        "id": "tbl_branch",
        "kind": "added",
        "section": "physical"
      }
    ],
    "physicalized": true
  },
  "diagnostics": [],
  "writes": []
}
```

```json
$ stc apply product/product.model.json ops.json --json   # op 1 names obj_nope
{
  "ok": false,
  "exitCode": 1,
  "diagnostics": [
    {
      "code": "OP_TARGET_NOT_FOUND",
      "file": "product/product.model.json",
      "hint": "Check the ID with stc show, or add obj_nope earlier in the batch.",
      "message": "No object obj_nope.",
      "objectId": "obj_nope",
      "opIndex": 1,
      "path": "/objects",
      "severity": "error"
    }
  ],
  "writes": []
}
```

### `stc add entity|attribute|vvl|rel <file> <name> …`

Sugar that builds one op and applies it; `data.id` is the assigned ID.

- `stc add entity <file> <name> [--id obj_…] [--layers conceptual,logical]` (default `logical`)
- `stc add attribute <file> <name> --object <obj_id> --logical-type <type> [--length n] [--precision p] [--scale s] [--id att_…]`
- `stc add vvl <file> <name> [--values A,B,C] [--id vvl_…]`
- `stc add rel <file> <name> --from <obj_id> --to <obj_id> --cardinality <1:1|1:N|M:N…> [--identifying] [--id rel_…]`
  (`--identifying` also makes the foreign key part of the `--to` object's key, see `stc set`)

```json
$ stc add attribute product/product.model.json "Opened on" --object obj_account --logical-type date --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "id": "att_opened_on",
        "logicalType": "date",
        "name": "Opened on",
        "objectId": "obj_account",
        "op": "addAttribute"
      }
    ],
    "changed": true,
    "dryRun": false,
    "id": "att_opened_on",
    "inverse": [
      {
        "id": "att_opened_on",
        "op": "removeAttribute"
      }
    ],
    "physicalChanges": [
      {
        "entity": "physicalColumn",
        "id": "col_account__opened_on",
        "kind": "added",
        "parentId": "tbl_account",
        "section": "physical"
      }
    ],
    "physicalized": true
  },
  "diagnostics": [],
  "writes": [
    "product/product.model.json"
  ]
}
```

### `stc rename <file> <target> <name> [--physical | --keep-physical] [--dry-run]`

Renames an object, attribute, relationship or code list, without writing an op batch. The ID never changes.
`<target>` is an ID, an exact name, or `<object name>.<attribute name>`. A name that fits several elements is a usage
error (exit 2) that lists their IDs. Like `stc apply`, the edit re-physicalizes in the same write.

The table or column follows the new name, unless its name is pinned (`stc import` pins the names it would not generate
itself). The output lists every table and column that is renamed with it, foreign key columns in other tables too, and
`data.renamed` has the same list. `--keep-physical` keeps all those names by pinning them, in the same write; `--dry-run`
shows the list first. When `data.physicalized` is false, the tables were not generated again and the listed names change
the next time they are.

If the name is pinned, the rename still succeeds, the output says which pinned name stays, and `data.pinned` lists it. `--physical`
drops that pin so the table or column is renamed too; if the new name is taken or not allowed, nothing is written
(exit 1). It drops only that element's own pin: foreign key columns in other tables keep theirs. If the table is
already deployed, only `stc compile ddl-databricks --mode alter` renames it and keeps the data; a create script makes
a new, empty table.

```text
$ stc rename product/product.model.json Account "Deposit account"      # its table is pinned as acct_mst
Renamed Account to Deposit account.
The table keeps its pinned name acct_mst. Run stc rename "product/product.model.json" obj_account "Deposit account" --physical to rename the table too.
To let every pinned name follow, run stc unpin "product/product.model.json".

$ stc rename product/product.model.json Branch Office --dry-run        # nothing pinned
Dry run: Renamed Branch to Office.
The table is renamed too: branch → office.
Also renamed: column branch_sk → office_sk in branch, column branch_sk → office_sk in account.
Add --keep-physical to keep the old names.
```

```json
$ stc rename product/product.model.json Account "Deposit account" --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "id": "obj_account",
        "op": "updateObject",
        "set": {
          "name": "Deposit account"
        }
      }
    ],
    "changed": true,
    "dryRun": false,
    "id": "obj_account",
    "inverse": [
      {
        "id": "obj_account",
        "op": "updateObject",
        "set": {
          "name": "Account"
        }
      }
    ],
    "physicalChanges": [],
    "physicalized": true,
    "pinned": [
      {
        "kind": "table",
        "name": "acct_mst"
      }
    ],
    "renamed": []
  },
  "diagnostics": [],
  "writes": [
    "product/product.model.json"
  ]
}
```

Each entry of `renamed` names the table it is in, by its old name:

```json
{ "from": "branch_sk", "id": "col_account__branch_sk", "kind": "column", "table": "account", "to": "office_sk" }
```

#### Many at once: `stc rename <file> --map <names.csv> [--physical] [--dry-run]`

The file has one `old name,new name` per line; a spreadsheet with two columns, saved as CSV, works. Semicolons and tabs
work too. A first line `old,new`, empty lines and lines that start with `#` are skipped. The old name is what `<target>`
takes, or the name in the database (`table` or `table.column`):

```text
old,new
LN_MST,Loan
LN_MST.LN_NO,Loan number
LN_MST.STRT_DT,Start date
```

It is one batch: all names change or none does. Old names are read before anything changes, so the order of the lines
does not matter and two names can be swapped. Foreign keys follow: an attribute that is a foreign key and has the name of
the key it points to gets the key's new name, unless a line names it. `--physical` lets pinned tables and columns follow,
foreign key columns too; other table settings, such as partitioning, stay.

```text
$ stc rename m.model.json --map names.csv --physical --dry-run
Dry run: Renamed 13 names from names.csv.
Also renamed, with the key they point to: BRW_MST.BRNCH_CD → Branch code, LN_MST.BRNCH_CD → Branch code.
4 tables and 13 columns renamed too:
  BRNCH_MST → branch (BRNCH_CD → branch_code, BRNCH_NM → branch_name)
  BRW_MST → borrower (BRNCH_CD → branch_code, BRW_NO → borrower_number, FULL_NM → full_name)
  LN_MST → loan (LN_NO → loan_number, BRW_NO → borrower_number, BRNCH_CD → branch_code, ORIG_AMT → original_amount, STRT_DT → start_date)
  PMT → payment (PMT_ID → payment_id, LN_REF → loan_number, PMT_DT → payment_date)
If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.
```

A line that cannot be used is a usage error (exit 2) with its number and the reason; all of them are listed at once. Names
that clash are refused (exit 1) with the lines they come from. Either way the file stays as it was.

```text
$ stc rename m.model.json --map names.csv
names.csv
  error CLI_USAGE: line 3: PMT.LN_REF is a foreign key column. It is generated from LN_MST.LN_NO and gets its name there, so remove this line.
  error CLI_USAGE: line 4: BRNCH_CD is the name of 3 things. Use one of: BRNCH_MST.BRNCH_CD, BRW_MST.BRNCH_CD, LN_MST.BRNCH_CD.
  error CLI_USAGE: line 5: the model has no NOPE. Use the name of an object, relationship or code list, or Object.Attribute; stc show lists them.
```

`data.names` has an entry per renamed element; `pinned` and `renamed` are as above.

```json
$ stc rename m.model.json --map names.csv --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "id": "obj_pmt",
        "op": "updateObject",
        "set": {
          "name": "Payment"
        }
      },
      {
        "id": "att_pmt_dt",
        "op": "updateAttribute",
        "set": {
          "name": "Paid on"
        }
      }
    ],
    "changed": true,
    "dryRun": false,
    "inverse": [
      {
        "id": "att_pmt_dt",
        "op": "updateAttribute",
        "set": {
          "name": "PMT_DT"
        }
      },
      {
        "id": "obj_pmt",
        "op": "updateObject",
        "set": {
          "name": "PMT"
        }
      }
    ],
    "names": [
      {
        "from": "PMT",
        "id": "obj_pmt",
        "kind": "object",
        "line": 1,
        "to": "Payment"
      },
      {
        "from": "PMT.PMT_DT",
        "id": "att_pmt_dt",
        "kind": "attribute",
        "line": 2,
        "to": "Paid on"
      }
    ],
    "physicalChanges": [],
    "physicalized": true,
    "pinned": [
      {
        "kind": "table",
        "name": "PMT"
      },
      {
        "kind": "column",
        "name": "PMT_DT"
      }
    ],
    "renamed": []
  },
  "diagnostics": [],
  "writes": [
    "m.model.json"
  ]
}
```

### `stc unpin <file> [names...] [--dry-run]`

Lets table and column names that were kept, by `stc import` for example, follow the names in the model again. Without names
it does so for the whole model. A name is an ID, an exact name or `<object name>.<attribute name>`: an object covers its
table and every column in it, a relationship its link table and foreign key columns. Only names change; partitioning,
clustering, types and other table settings stay. Names pinned on a registry link stay too, since they live in `registry.json`.

An old name stays, and `data.kept` says why, when the model is not valid without it, for example because two columns would
get the same name. That is not an error.

```text
$ stc unpin m.model.json PMT LN_MST.STRT_DT --dry-run
Dry run: 1 table and 4 columns now follow the names in the model:
  LN_MST (STRT_DT → strt_dt)
  PMT → pmt (PMT_ID → pmt_id, LN_REF → LN_NO, PMT_DT → pmt_dt)
If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.
```

```json
$ stc unpin m.model.json PMT --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "op": "setPhysicalization",
        "physicalization": {
          "params": {
            "clusterBy": [
              "att_pmt_dt"
            ]
          },
          "pattern": "1:1"
        },
        "target": "obj_pmt"
      },
      {
        "op": "setPhysicalization",
        "physicalization": null,
        "target": "rel_ln_mst_pmt"
      }
    ],
    "changed": true,
    "dryRun": false,
    "inverse": [
      {
        "op": "setPhysicalization",
        "physicalization": {
          "params": {
            "fkColumns": [
              {
                "attr": "att_ln_no",
                "end": "from",
                "name": "LN_REF"
              }
            ]
          }
        },
        "target": "rel_ln_mst_pmt"
      },
      {
        "op": "setPhysicalization",
        "physicalization": {
          "params": {
            "clusterBy": [
              "att_pmt_dt"
            ],
            "columns": [
              {
                "attr": "att_pmt_id",
                "physicalName": "PMT_ID"
              },
              {
                "attr": "att_pmt_dt",
                "physicalName": "PMT_DT"
              }
            ],
            "tableName": "PMT"
          },
          "pattern": "1:1"
        },
        "target": "obj_pmt"
      }
    ],
    "kept": [],
    "physicalChanges": [
      {
        "entity": "physicalObject",
        "fields": [
          {
            "after": "pmt",
            "before": "PMT",
            "path": "/name"
          }
        ],
        "id": "tbl_pmt",
        "kind": "changed",
        "section": "physical"
      },
      {
        "entity": "physicalColumn",
        "fields": [
          {
            "after": "LN_NO",
            "before": "LN_REF",
            "path": "/name"
          }
        ],
        "id": "col_pmt__ln_no",
        "kind": "changed",
        "parentId": "tbl_pmt",
        "section": "physical"
      },
      {
        "entity": "physicalColumn",
        "fields": [
          {
            "after": "pmt_dt",
            "before": "PMT_DT",
            "path": "/name"
          }
        ],
        "id": "col_pmt__pmt_dt",
        "kind": "changed",
        "parentId": "tbl_pmt",
        "section": "physical"
      },
      {
        "entity": "physicalColumn",
        "fields": [
          {
            "after": "pmt_id",
            "before": "PMT_ID",
            "path": "/name"
          }
        ],
        "id": "col_pmt__pmt_id",
        "kind": "changed",
        "parentId": "tbl_pmt",
        "section": "physical"
      }
    ],
    "physicalized": true,
    "renamed": [
      {
        "from": "PMT",
        "id": "tbl_pmt",
        "kind": "table",
        "table": "PMT",
        "to": "pmt"
      },
      {
        "from": "PMT_ID",
        "id": "col_pmt__pmt_id",
        "kind": "column",
        "table": "PMT",
        "to": "pmt_id"
      },
      {
        "from": "LN_REF",
        "id": "col_pmt__ln_no",
        "kind": "column",
        "table": "PMT",
        "to": "LN_NO"
      },
      {
        "from": "PMT_DT",
        "id": "col_pmt__pmt_dt",
        "kind": "column",
        "table": "PMT",
        "to": "pmt_dt"
      }
    ]
  },
  "diagnostics": [],
  "writes": [
    "m.model.json"
  ]
}
```

### `stc set <file> <target> <field=value...> [--dry-run]`

Sets fields of one object, attribute, relationship or code list, found like in `stc rename`. All fields go in as one
op, so fields that need each other work: `logicalType=decimal precision=18 scale=2`.

- The fields and their types come from the update ops (`stc schema ops`). An unknown field is a usage error that lists
  the ones you can set; a value of the wrong type names what the field takes.
- Lists are comma-separated and replace the whole list (`synonyms=State,Phase`). References take an ID (`vvlRef=vvl_loan_status`).
- `field=` with no value clears the field.
- `identifying=true` on a relationship puts its foreign key in the child's (`to` object's) primary key; `false` takes it
  out and keeps the columns and the foreign key. It is not stored: it becomes ordinary ops on the child's attributes, in
  the same batch. A parent that keeps history is then referenced by its business key. Where the child cannot take the
  parent's key (a many-to-many link, a parent without a usable key, keys that would come from each other) it is a usage
  error that says why.
- `supertype=<obj_id>` makes an object a kind of another. An object with kinds is stored as a table per kind unless its
  pattern says otherwise. When it gets its first kind, a pattern `1:1` it had (for example from an import that pinned its
  table name) becomes `subtype.split` in the same batch, as on the canvas, and the command says so. If the parent keeps
  history, links that are part of their child's key now use its business key, so they stay part of it.
- Names change with `stc rename`. Fields with several parts (`fkOf`, `rules`, `distribution`), layers, physical options
  and edits to several elements at once need `stc apply`.

```json
$ stc set product/product.model.json Funds identifying=true --dry-run --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "fields": {
          "fkOf": {
            "attr": "att_account_id",
            "relationship": "rel_funds"
          },
          "keyRole": "primary"
        },
        "id": "att_account_id_2",
        "index": 0,
        "logicalType": "bigint",
        "name": "Account id",
        "objectId": "obj_loan",
        "op": "addAttribute"
      },
      …
    ],
    "changed": true,
    "dryRun": true,
    "id": "rel_funds",
    …
  },
  "diagnostics": [],
  "writes": []
}
```

In the command layer `SetInput.fields` is an object of field name to text, e.g. `{ "nullable": "false" }`.

```json
$ stc set product/product.model.json Loan.Status length=10 nullable=false default=1 "synonyms=State, Phase" vvlRef=vvl_loan_status "description=a = b" --dry-run --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "id": "att_status_2",
        "op": "updateAttribute",
        "set": {
          "default": "1",
          "description": "a = b",
          "length": 10,
          "nullable": false,
          "synonyms": [
            "State",
            "Phase"
          ],
          "vvlRef": "vvl_loan_status"
        }
      }
    ],
    "changed": true,
    "dryRun": true,
    "id": "att_status_2",
    "inverse": [
      {
        "id": "att_status_2",
        "op": "updateAttribute",
        "unset": [
          "length",
          "nullable",
          "default",
          "synonyms",
          "vvlRef",
          "description"
        ]
      }
    ],
    "physicalChanges": [
      {
        "entity": "physicalColumn",
        "fields": [
          {
            "after": false,
            "before": true,
            "path": "/nullable"
          }
        ],
        "id": "col_loan__status_2",
        "kind": "changed",
        "parentId": "tbl_loan",
        "section": "physical"
      }
    ],
    "physicalized": true
  },
  "diagnostics": [],
  "writes": []
}
```

### `stc registry add <id> <path> [--ontology <path>] [--registry <path>]`

Registers a model (paths are relative to `registry.json`; the files must exist). Creates `registry.json` in the
cwd (or at `--registry`) when none is found. `data` is the applied op, its inverse and `data.registry`.

### `stc registry link <from> <to> --relationship <name> --cardinality <c> [--owner <modelId> --pattern bridge|fk] [--id lnk_…] [--registry <path>]`

Adds a cross-model link between `<modelId>:<obj_id>` refs; both must resolve. `--owner` and `--pattern` go together
and set the link's physicalization (D44).

```json
$ stc registry link customer:obj_customer product:obj_account --relationship holds --cardinality M:N --owner customer --pattern bridge --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "applied": [
      {
        "cardinality": "M:N",
        "from": "customer:obj_customer",
        "id": "lnk_holds",
        "op": "addLink",
        "physicalization": {
          "owner": "customer",
          "pattern": "bridge"
        },
        "relationship": "holds",
        "to": "product:obj_account"
      }
    ],
    "changed": true,
    "dryRun": false,
    "id": "lnk_holds",
    "inverse": [
      {
        "id": "lnk_holds",
        "op": "removeLink"
      }
    ],
    "registry": "registry.json"
  },
  "diagnostics": [],
  "writes": [
    "registry.json"
  ]
}
```

### `stc registry list [--registry <path>]`

```json
$ stc registry list --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "links": [
      {
        "cardinality": "M:N",
        "from": "customer:obj_customer",
        "id": "lnk_holds",
        "physicalization": {
          "owner": "customer",
          "pattern": "bridge"
        },
        "relationship": "holds",
        "to": "product:obj_account"
      }
    ],
    "models": [
      {
        "id": "customer",
        "path": "customer/customer.model.json"
      },
      {
        "id": "product",
        "path": "product/product.model.json"
      },
      {
        "id": "reference",
        "path": "reference/reference.model.json"
      }
    ],
    "registry": "registry.json"
  },
  "diagnostics": [],
  "writes": []
}
```

### `stc physicalize [file] [--registry [path]] [--check]`

Regenerates the physical section of a model from its logical layer (D23, D25). With a file and no `--registry`,
cross-model links resolve through the `registry.json` found by walking up; a model whose physical layer holds
link tables refuses (`REF_CROSS_UNCHECKED`, exit 1) when there is none. With `--registry` and no file it
regenerates every registered model (D44). Writes are all or nothing: if any model fails, none is written. A model
that is already up to date is not rewritten (its mtime is untouched). `data.models[].changes` is the semantic
diff of the physical section, stored to generated.

`--check` writes nothing and exits 1 on drift (`PHYSICAL_DRIFT`); an engineVersion-only difference is a
`PHYSICAL_ENGINE_VERSION` warning (exit 0).

```json
$ stc physicalize customer/customer.model.json --check --json      # a physical column was renamed by hand
{
  "ok": false,
  "exitCode": 1,
  "data": {
    "check": true,
    "models": [
      {
        "changed": true,
        "changes": [
          {
            "entity": "physicalColumn",
            "fields": [
              {
                "after": "preferred_currency",
                "before": "pref_ccy",
                "path": "/name"
              }
            ],
            "id": "col_customer__preferred_currency",
            "kind": "changed",
            "parentId": "tbl_customer",
            "section": "physical"
          }
        ],
        "file": "customer/customer.model.json"
      }
    ]
  },
  "diagnostics": [
    {
      "code": "PHYSICAL_DRIFT",
      "file": "customer/customer.model.json",
      "fixes": [
        {
          "ops": [],
          "physicalize": true,
          "title": "Run stc physicalize"
        }
      ],
      "hint": "Run stc physicalize; physical is generated, so hand edits are overwritten.",
      "message": "col_customer__preferred_currency is changed (/name).",
      "objectId": "col_customer__preferred_currency",
      "path": "/physical/0/columns/1/name",
      "severity": "error"
    }
  ],
  "writes": []
}
```

### `stc diff <a> <b>` / `stc diff <file> [--from <ref>]` `[--include-layout] [--format json|markdown|html]`

Semantic diff of two model files (or two registry files), reported by ID: code list values by code, diagram nodes by
ref. A rename is `changed` with a `/name` field, never remove plus add. Non-canonical ordering is not a change;
diagram layout is left out unless `--include-layout`. Exit 0 whether or not there are changes; exit 2 for any
other `--format`.

**One file** compares the file on disk with its committed version at Git revision `--from` (default `HEAD`), so
you can see what you changed on the canvas, which saves in place, without keeping a copy. Two files plus `--from`
is a usage error (exit 2). Exit 3, with a message that never includes an absolute path, when the file is not in a
Git repository, when the revision does not exist, or when the file is not committed at that revision (for
example right after `stc import ddl`). Those three come with a hint: commit the baseline first
(`git add`, then `git commit`), or compare two files.

```json
$ stc diff loans.model.json --json      # imported into a repo with earlier commits, not committed yet
{
  "ok": false,
  "exitCode": 3,
  "diagnostics": [
    {
      "code": "CLI_IO",
      "file": "loans.model.json",
      "hint": "Commit the baseline first (git add, then git commit), or compare two files with stc diff <before> <after>.",
      "message": "loans.model.json is not in Git revision 'HEAD'",
      "objectId": null,
      "path": "",
      "severity": "error"
    }
  ],
  "writes": []
}
```

**Output.** Without `--json`, `stc diff` prints a report (the same as `--format markdown`): grouped by section
and then by object (attributes under their object, values under their code list, columns under their table), with
field-level before/after, generated physical changes in their own section after the logical ones, and layout
changes collapsed. `--format html` prints the report as a standalone page with no scripts or network requests,
for PR review (D32); `--format json` prints one line per change. With `--json`, `data.changes` is the change list;
`--format markdown|html` adds the report as `data.text`.

```markdown
$ stc diff customer/customer.model.json v2.model.json --format markdown
## `v2.model.json` (Customer)

Logical: 1 changed

### Objects

#### object **Customer** (`obj_customer`)

| Item | Change | Field | Before | After |
| --- | --- | --- | --- | --- |
| attribute **Home currency** (`att_preferred_currency`) | changed | `/name` | `"Preferred currency"` | `"Home currency"` |
```

```json
$ stc diff customer/customer.model.json v2.model.json --json      # one attribute renamed
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "changes": [
      {
        "entity": "attribute",
        "fields": [
          {
            "after": "Home currency",
            "before": "Preferred currency",
            "path": "/name"
          }
        ],
        "id": "att_preferred_currency",
        "kind": "changed",
        "parentId": "obj_customer",
        "section": "objects"
      }
    ]
  },
  "diagnostics": [],
  "writes": []
}
```

### `stc compile <target> <file> [--out <dir>] [--registry [path]] [target options]`

Alias: `stc generate`. Runs a compile target (D35) from `@stc/generators` on a model; the target ID is the
command's first argument (there is no `--target` flag). Exit 2 for an unknown target ID or options that fail the
target's `optionsSchema`; exit 1 when the model is invalid (including a stale physical layer) or the target's
`check` reports an error. Nothing is written unless the compile succeeds; then every artifact is written
atomically under `--out` (default: the current directory).

Target options are flags: `--allow-destructive` becomes `{ "allowDestructive": true }`. A flag whose schema
property is a boolean takes no value; any other takes the next argument or `--flag=value`, and values are coerced
to the schema's types. Put `--registry` after the file, or use `--registry=<path>`, so it does not take the file as
its path.

`stc compile --help` lists every target with its options, read from each target's `optionsSchema`;
`stc compile <target> --help` lists only that target's. `--[no-]checks` means both `--checks` and `--no-checks` work:

```console
$ stc compile ddl-databricks --help
…
Options of target ddl-databricks:
  --mode <create|alter>     create: DDL for every table. alter: only the changes
                            since the --from version. (default: create)
  --from <value>            The deployed version, as a model file or Git ref.
                            Required with --mode alter.
  --[no-]allow-destructive  With --mode alter: write changes that can lose data
                            instead of refusing them. (default: false)
  --catalog <value>         Catalog of the tables. Default: the model's
                            settings.ddl.catalog, else main.
  --schema <value>          Schema of the tables. Default: the model's
                            settings.ddl.schema, else the model ID.
  --[no-]checks             CHECK constraints from code lists and min/max.
                            Default: the model's settings.ddl.checks, else true.
```

With `--json` the envelope lists the artifacts (without their content):

```json
$ stc compile ddl-databricks customer/customer.model.json --out build --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "artifacts": [
      {
        "mediaType": "application/sql",
        "path": "deploy.sql"
      },
      {
        "mediaType": "application/sql",
        "path": "tables/address.sql"
      },
      {
        "mediaType": "application/sql",
        "path": "tables/customer.sql"
      },
      {
        "mediaType": "application/sql",
        "path": "tables/customer_address.sql"
      },
      {
        "mediaType": "application/sql",
        "path": "tables/holds.sql"
      }
    ],
    "out": "build",
    "target": "ddl-databricks"
  },
  "diagnostics": [],
  "writes": [
    "build/deploy.sql",
    "build/tables/address.sql",
    "build/tables/customer.sql",
    "build/tables/customer_address.sql",
    "build/tables/holds.sql"
  ]
}
```

#### Target `ddl-databricks`

Compiles the model's **physical** layer (never the logical one) to Unity Catalog DDL: one
`tables/<table name>.sql` per table plus `deploy.sql`, which runs every `CREATE TABLE` (with its CHECKs) first and
every foreign key last, so table order and FK cycles do not matter. Output is deterministic. Tables are Delta,
with `NOT NULL`, comments from object and attribute descriptions, `PARTITIONED BY` / `CLUSTER BY` /
`TBLPROPERTIES` from the physicalization params, and informational `PRIMARY KEY` / `FOREIGN KEY` constraints.

| Option | Default | Meaning |
|--------|---------|---------|
| `--mode create\|alter` | `create` | `create`: full DDL. `alter`: `alter.expand.sql` and `alter.contract.sql` from the `--from` version to this one (D69). |
| `--from <file\|git-ref>` | | Required with `--mode alter`: a model file, or else a Git ref at which this model file is read (`git show <ref>:<file>`). |
| `--allow-destructive` | off | Alter mode: emit destructive changes instead of refusing them. |
| `--catalog <c>` | `settings.ddl.catalog`, else `main` | Unity Catalog catalog, for this model's tables and those of other models. |
| `--schema <s>` | `settings.ddl.schema`, else the model ID | Schema for this model's tables. Tables of other models (cross-model FKs) use their own setting. |
| `--checks`, `--no-checks` | `settings.ddl.checks`, else on | `CHECK` constraints from attribute code lists (`IN (...)` over every code) and `min`/`max`. |

Save the last three in the model with the `updateSettings` op, so the CLI and VS Code compile the same DDL (D74); a flag
wins over the setting. A CHECK on a nullable column starts with `col IS NULL OR`, because Delta rejects a row whose CHECK
is NULL. When the model has rules the DDL does not enforce, the header of `deploy.sql` lists them:

```sql
-- Rules in the model that this DDL does not enforce:
--   loan.principal: unique
--   loan.product_type: code list (CHECK constraints are off)
```

The list covers unique attributes, text patterns, attributes that only apply under a condition, object rules and empty
code lists, plus code lists and `min`/`max` when checks are off.
Primary and foreign keys are informational in Databricks and are not in the list.

A cross-model FK (or, with checks on, a cross-model code list) needs the registry; without one the compile exits 1
with `REF_CROSS_UNCHECKED`. Each golden DDL file is parsed in CI with sqlglot's Databricks dialect
(`python tools/check-ddl.py`).

Table files are named after the physical table, so renaming a table renames its file; the table's ID stays in the
file's header. Characters that Windows does not allow in file names, and names it reserves such as `con`, are written
as `%XX`. Compile never deletes files: after a table is renamed or removed, its old file stays in `--out` until you
delete it. That includes the `tables/tbl_*.sql` files that earlier versions wrote. Run `deploy.sql`, or compile into an
empty folder, rather than running everything in `tables/`.

**Alter mode** diffs the physical layers of the two versions (core's semantic diff, by ID) and emits only the
statements that change, split into two files that it always writes both of (D69; the contract file may hold only
its header). Run them in order, with your own fill in between:

1. `alter.expand.sql` runs on a populated table and never tightens or drops a column: the table settings the
   changes need (below), dropped CHECKs, the dropped PKs and FKs of renamed tables and columns, table and column renames, other dropped FKs, new columns (always
   nullable, because Delta rejects `NOT NULL` in `ADD COLUMN`), type widening (`ALTER COLUMN ... TYPE`),
   `DROP NOT NULL`, comments, clustering, table properties and new tables.
   Databricks refuses `DROP NOT NULL` on a primary key column, so for a column that leaves the key it runs after the old
   key is dropped, which is in the contract file unless the table or a key column is renamed.
2. **The fill is yours.** Existing rows have no value in the new columns. STC never generates the `UPDATE` or
   `MERGE`, because the fill can carry business rules only your team knows.
3. `alter.contract.sql`: `SET NOT NULL` on the new columns, then on existing columns that become `NOT NULL`,
   dropped and re-added primary keys, destructive drops, the rename and `SET NOT NULL` of re-typed columns, then new
   CHECKs and new FKs. A primary key on a re-typed column is dropped before the old column and added once the new one
   is `NOT NULL`; the FKs on that column, or referencing it, are dropped in the expand file and added last.

**Table settings (D83).** Databricks refuses some changes until a table property is on, so `alter.expand.sql` starts by
setting it, only on the tables whose change needs it and whose model does not already have it:

| Change to an existing table | Property |
| --- | --- |
| Rename, drop or re-create a column | `delta.columnMapping.mode` = `name` |
| Widen a type | `delta.enableTypeWidening` = `true` |
| Get a first `TIMESTAMP_NTZ` column | `delta.feature.timestampNtz` = `supported` |

```sql
ALTER TABLE `main`.`product`.`loan` SET TBLPROPERTIES ('delta.columnMapping.mode' = 'name');
```

**Older readers may no longer be able to read these tables afterwards**, so check what else reads them before you run the
file. The settings stay on, and setting them again does no harm. They are in the expand file even when only the contract
file needs them, for example for a drop. STC does not add them to the model. If the model's own `tableProperties` rule the
change out (column mapping `none`, or type widening `false`), the compile exits 1 with `PHYS_PARAM_INVALID` and writes
nothing, also with `--allow-destructive`. The same goes for column mapping newly set to `id`, or changed from `id` to
`name`, whatever else changes: Databricks cannot switch an existing table either way.

Keys that Databricks would drop on its own are dropped and added again: `RENAME COLUMN` takes the PK and FKs that use the
column with it, and `DROP TABLE` the FKs that reference the table. Databricks does not document what a table rename does
to keys, so STC treats it the same way. A renamed key column or table loses its keys in the expand file and gets them back
in the contract file, and so do FKs to a table that is dropped and recreated.

FKs in other models are not in these files. If one references a key that is dropped here, drop it before the expand file
(Databricks refuses to drop a referenced primary key), and add it again after the contract file. Do the same for an FK to
a table that is dropped and recreated.

CHECKs in alter mode (D74):

- An `ADD CONSTRAINT` fails if existing rows break the rule. Fix those rows first, or compile with `--no-checks`.
- When the `--from` version is older than format 1.12, has no `settings.ddl.checks`, and you pass no flag, STC cannot tell
  whether its CHECKs are deployed. It drops each one with `IF EXISTS` and adds it again. Save `checks` in the model to
  stop this. A newer version without the setting had checks on.
- Flags apply to both versions. If CHECKs were deployed with a flag that differs from the model setting, pass the same
  flag here.

A changed catalog or schema means the tables would be dropped and recreated, so it is refused without
`--allow-destructive`. If the tables are already there (you deployed with a flag and then saved it in the model), pass
`--catalog` / `--schema` and they are altered in place.

When the contract file needs data work from you, the compile warns `ALTER_NEEDS_BACKFILL` (exit 0, both files written).
The header of `alter.contract.sql` repeats the list, for whoever runs that file. `--json` has it in `details`, so a
pipeline can build a checklist:

| `details` | What it lists |
| --- | --- |
| `columns` | New columns that become `NOT NULL`. |
| `replacements` | Columns and new tables that take over from something the contract file drops, and what they replace (`replaces`), also when they may be empty. What you do not copy is lost. An entry without `column` is a whole table; `existing: true` marks a column that is not new and already holds values. |
| `tightened` | Existing columns that become `NOT NULL`. `SET NOT NULL` fails while a row has no value. |
| `recreated` | Tables that are dropped and created again empty: save their rows first and load them afterwards. |

Only `columns` is always there. A column can be in both `columns` and `replacements`; the message and the header name it
once. A dropped column that nothing takes over from is not listed: only `DDL_DESTRUCTIVE_CHANGE` names it.

Set `settings.diagnostics.ALTER_NEEDS_BACKFILL` to `off` to silence it, or to `error` to make the compile exit 1 and
write nothing. The setting changes only the diagnostic: the SQL is byte-identical either way.

```json
$ stc compile ddl-databricks product/product.model.json --mode alter --from main --out build --json
{
  "data": {
    "artifacts": [
      { "mediaType": "application/sql", "path": "alter.expand.sql" },
      { "mediaType": "application/sql", "path": "alter.contract.sql" }
    ],
    "out": "build",
    "target": "ddl-databricks"
  },
  "diagnostics": [
    {
      "code": "ALTER_NEEDS_BACKFILL",
      "details": { "columns": [{ "column": "term_months", "table": "loan" }] },
      "file": "product/product.model.json",
      "hint": "Run alter.expand.sql, fill what is listed with your own UPDATE, INSERT or MERGE, then run alter.contract.sql.",
      "message": "Fill loan.term_months before running alter.contract.sql: it sets them NOT NULL, and existing rows have no value in them.",
      "objectId": null,
      "path": "/physical",
      "severity": "warning"
    }
  ],
  "exitCode": 0,
  "ok": true,
  "writes": ["build/alter.expand.sql", "build/alter.contract.sql"]
}
```

A dropped table or column, a type change that is not a widening (integers up, `FLOAT` to `DOUBLE`, `DATE` to
`TIMESTAMP_NTZ`, `DECIMAL` keeping or growing scale and integer digits), or a partitioning change (the table is
dropped and recreated) is refused with `DDL_DESTRUCTIVE_CHANGE` (exit 1, nothing written) unless
`--allow-destructive`; the drop then goes in the contract file. A type change that is not a widening adds the new
column (nullable) in the expand file and keeps the old one, so your fill can convert the old values by your own
rules; the contract file drops the old column, renames the new one, then sets `NOT NULL`. While the old column still
holds the name, the new one gets a temporary name: `<name>_new` (then `_new2`, `_new3`, ...), cut to fit
`namingStandard.maxLength` and never a reserved word or another column's name. It is listed by that
temporary name in `ALTER_NEEDS_BACKFILL`, since that is the column you fill. A `--from` that is neither a file nor a
known ref exits 3.

Two foreign keys that hold the same key of different parents share one column. Two links to the same parent get a column
each, named from the link (`refinances_loan_id`). So adding a second link to a parent renames the first link's column, and
alter mode refuses that as destructive: pin the deployed name on the first link (`fkColumns`) to keep its column and data.

```json
$ stc compile ddl-databricks product/product.model.json --mode alter --from main --json
{
  "ok": false,
  "exitCode": 1,
  "diagnostics": [
    {
      "code": "DDL_DESTRUCTIVE_CHANGE",
      "file": "product/product.model.json",
      "message": "Column maturity_date of `main`.`product`.`loan` would be dropped. Pass --allow-destructive to emit it.",
      "objectId": "col_loan__maturity_date",
      "path": "/physical",
      "severity": "error"
    }
  ],
  "writes": []
}
```

**Running it on Databricks (manual check).** Create the schemas first (`CREATE SCHEMA IF NOT EXISTS
main.product;` and so on), deploy models that others reference first (for the example: `product`, then
`customer`), then paste each `deploy.sql` into the Databricks SQL editor attached to a SQL warehouse and run all
statements. Informational PK/FK constraints need Unity Catalog. Re-running fails on existing tables by design:
create mode never replaces a table.

### `stc import ddl <file.sql> [--out <file> --id <modelId> | --into <model>] [--unpin]`

Imports Databricks DDL (`CREATE TABLE`, `CREATE VIEW`, `ALTER TABLE … ADD CONSTRAINT`) as **logical** objects
(D29). It parses text only; it never connects to a database. The import is a batch of model ops (validate → apply →
physicalize → validate), so nothing is written unless the result is valid and nothing physical is edited (D23).

- Tables become objects; columns become attributes (types mapped to logical types, `NOT NULL`, comments as
  descriptions, the primary key as `keyRole: primary`). Names and types that the defaults would not regenerate are
  pinned as `1:1` physicalization params (a renamed table as `tableName`, D71), together with `PARTITIONED BY`, `CLUSTER BY` and `TBLPROPERTIES`.
- An FK to another imported table's primary key becomes a 1:N relationship, whose FK columns are then generated
  (pinned when renamed, so importing never renames a column). FK columns in the primary key, `CLUSTER BY` or
  `PARTITIONED BY` stay attributes that declare `fkOf`, so they keep the key role and clustering (D43). So do a column that
  several FKs share and a `NOT NULL` column next to a nullable one in the same FK; the other FKs that share the column pin
  its name, so it stays one column (D75). A table made only of two FKs that form its primary key becomes an M:N bridge, unless another table references it.
- `CHECK (col IN (...))` becomes a proposed code list; `col >= x` / `col <= x` become `min` / `max`. A leading
  `col IS NULL OR` is understood. A nullable column whose CHECK lacks it is reported as `changed`, because the
  generated CHECK allows NULL.
- A new model keeps the first table's catalog and schema in `settings.ddl` when they are not the defaults (D74).
- `--unpin` lets the tables and columns it imports follow the names in the model at once, like `stc unpin`; `data` then has `renamed`
  and `kept`. Without it, names that STC would write differently stay as in the source, because deployed tables depend on them,
  and the report says how many. The differences are always counted before the names change.
- Without `--into` it writes a new model file (`--out`, default `<id>.model.json`; `--id`, default the first
  table's schema) and refuses to overwrite one. `--into` adds only the tables its physical layer does not already
  have.

Without `--json` the command prints a summary line, then the differences in plain words. Every lost item is listed, once;
differences in names or order only are counted:

```console
$ stc import ddl legacy.sql --out lending/lending.model.json --id lending
Imported into lending/lending.model.json (model lending, 28 op(s)).
1 lost, 1 changed, 1 proposed, 13 harmless difference(s).
Lost:
  OPEN_REMINDER: CREATE VIEW: Views are not imported.
Changed:
  REMINDER: CHECK (STAT_CD IN ('OPEN', 'SENT')) now accepts NULL.
Proposed, please review:
  REMINDER: CHECK (STAT_CD IN ('OPEN', 'SENT')): Proposed the code list STAT_CD; review its labels.
Harmless (only names or order differ): 12 renamed constraint(s), 1 table(s) with reordered columns.
17 table and column names kept as in the source. To let them follow the names in the model, run stc unpin "lending/lending.model.json", or import with --unpin.
```

With `--json`, `unmapped` lists what could not be carried as written: views, cross-model FKs (they need `stc registry link`), an FK whose key or clustering column has
a different type from the key it references, an FK that shares a column with another FK leading to a different key (its columns are kept), an FK the source repeats (kept once), other CHECKs, `LOCATION` and other clauses, and approximate types. `residuals` compares the source with
the DDL the imported model compiles to; an empty list means `stc compile ddl-databricks` reproduces it exactly.

Every item in both lists has a `category`:

- `lost`: not carried over (a column, FK, view, clause or comment). A source column missing from the model always has a `lost` item, for its table if the whole table is missing.
- `changed`: carried over differently (a renamed constraint, reordered columns, an approximate type, a table the model already has).
- `proposed`: derived from the source for you to review (a code list from a `CHECK`).

```json
{
  "category": "lost",
  "item": "CREATE VIEW",
  "message": "Views are not imported.",
  "table": "OPEN_REMINDER"
}
```

```console
$ stc import ddl build/deploy.sql --out product/product.model.json --id product --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "file": "product/product.model.json",
    "modelId": "product",
    "ops": 13,
    "residuals": [],
    "unmapped": [
      {
        "category": "proposed",
        "item": "CHECK (`currency` IN ('EUR', 'GBP', 'USD'))",
        "message": "Proposed the code list Currency; review its labels.",
        "table": "account"
      },
      {
        "category": "proposed",
        "item": "CHECK (`product_type` IN ('PERSONAL_LOAN', 'MORTGAGE', 'CAR_LOAN', 'OVERDRAFT'))",
        "message": "Proposed the code list Product type; review its labels.",
        "table": "loan"
      }
    ]
  },
  "diagnostics": [],
  "writes": [
    "product/product.model.json"
  ]
}
```

### `stc import unity-catalog --warehouse <id> --catalog <c> --schema <s> [--out <file> --id <modelId> | --into <model>] [--unpin]`

Imports a Unity Catalog schema the same way as `stc import ddl` (same planner, same plain and `--json` reports, same `--into`/`--out`/`--id`/`--unpin`
rules; `--id` defaults to the schema). It reads `information_schema` (`tables`, `columns`, `table_constraints`,
`key_column_usage`, `referential_constraints`) with four read-only `SELECT` statements through the Databricks SQL
Statement API on the given SQL warehouse; it never writes to the workspace. Partition columns come from
`partition_index`. CHECK constraints, `CLUSTER BY` and table properties are not in `information_schema`, so they are
not imported (listed in `unmapped`), and neither are views or FKs to another catalog.

Credentials follow the Databricks CLI: `DATABRICKS_HOST` and `DATABRICKS_TOKEN`, otherwise `host` and `token` from the
`DATABRICKS_CONFIG_PROFILE` profile (default `DEFAULT`) of `DATABRICKS_CONFIG_FILE` (default `~/.databrickscfg`).
Only personal access tokens are supported. No credentials exits 2; an HTTP or statement failure exits 3; nothing is
written in either case.

```console
$ stc import unity-catalog --warehouse 0000000000000000 --catalog main --schema product --out product/product.model.json --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "file": "product/product.model.json",
    "modelId": "product",
    "ops": 11,
    "residuals": [],
    "unmapped": [
      {
        "category": "lost",
        "item": "information_schema",
        "message": "CHECK constraints, CLUSTER BY and table properties are not in information_schema; not imported."
      }
    ]
  },
  "diagnostics": [],
  "writes": [
    "product/product.model.json"
  ]
}
```

### `stc merge <base> <ours> <theirs> --path <path> [--layout ours|theirs]`

Semantic 3-way merge of a model or ontology file, by ID, for use as a Git merge driver. Enable it once per clone:

```sh
git config merge.stc.driver "stc merge %O %A %B --path %P"
```

`<ours>` (`%A`) is a temp file, so `--path` (`%P`, the real path) picks the file kind, finds `registry.json` by walking
up, and names the conflict report. Non-overlapping changes merge automatically; layout (diagram) conflicts go to
`--layout` (default `ours`) and are never reported; the physical section is not merged but regenerated from the
merged logical layer with the registry. A true conflict (the same field changed differently, a delete against a
modify, two different reorders) keeps ours, so `<ours>` is still written and valid, and is listed in
`<path>.stc-conflicts.json` with the base, ours and theirs values; the command then exits 1 so Git marks the file
conflicted. There are never `<<<<<<<` markers. When the merge leaves another registered model's physical layer stale
(D44), it is a `PHYSICAL_DRIFT` warning on that file; run `stc physicalize --registry`. A merge result that breaks a
rule (e.g. theirs added a relationship to an object ours removed) exits 1 and writes nothing.

```json
$ stc merge .merge_base .merge_ours .merge_theirs --path customer/customer.model.json --json   # both renamed one attribute
{
  "ok": false,
  "exitCode": 1,
  "data": {
    "conflicts": 1,
    "file": "customer/customer.model.json",
    "report": "customer/customer.model.json.stc-conflicts.json",
    "stale": []
  },
  "diagnostics": [
    {
      "code": "MERGE_CONFLICT",
      "file": "customer/customer.model.json",
      "message": "both sides changed it differently",
      "objectId": "att_preferred_currency",
      "path": "/objects/0/attributes/1/name",
      "severity": "error"
    }
  ],
  "writes": [
    ".merge_ours",
    "customer/customer.model.json.stc-conflicts.json"
  ]
}
```

### `stc schema <model|registry|ontology|ops|cli-result|commands|dq|question|cogitator-manifest|ledger>`

Prints a published JSON Schema (D57). DQ and Noosphere op batches are `$defs/dqOpBatch` in `dq` and `$defs/ontologyOpBatch` in `ontology`. Human mode prints the schema itself; `--json` wraps it.

```json
$ stc schema registry --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "name": "registry",
    "schema": { "…": "the registry.schema.v1.json document" }
  },
  "diagnostics": [],
  "writes": []
}
```

### `stc explain [code]`

Prints a diagnostic code's severity, the gates that check it, its one-line `fix` and its long explanation (like
`rustc --explain`); with no code, every code with its severity and description. An unknown code is a usage error.
Human mode prints the text; `--json` (and MCP) return the same as `data`.

```json
$ stc explain PHYSICAL_DRIFT --json
{
  "ok": true,
  "exitCode": 0,
  "data": {
    "code": "PHYSICAL_DRIFT",
    "description": "The stored physical section differs from a fresh physicalize run (hand edit or stale).",
    "explain": "The physical section is generated from the logical model and must equal what a fresh physicalize run produces. …",
    "fix": "Run `stc physicalize <file>`.",
    "gates": [
      "validate",
      "check"
    ],
    "severity": "error"
  },
  "diagnostics": [],
  "writes": []
}
```

`stc physicalize` and `stc diff` are documented with the issues that add them.
