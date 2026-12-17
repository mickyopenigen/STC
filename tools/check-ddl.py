"""CI grammar check for generated Databricks DDL (P3a): every golden .sql must parse with sqlglot's databricks dialect.

Usage: python tools/check-ddl.py [dir ...]  (default: the generators and CLI __golden__ directories)
A statement sqlglot cannot model falls back to exp.Command; that counts as a failure, not a pass.
"""
import pathlib
import sys

import sqlglot
from sqlglot import exp

dirs = sys.argv[1:] or ["packages/generators/test/__golden__", "packages/cli/test/__golden__"]
files = sorted(f for d in dirs for f in pathlib.Path(d).rglob("*.sql"))
if not files:
    sys.exit("check-ddl: no .sql files found")
failed = 0
for f in files:
    try:
        stmts = [s for s in sqlglot.parse(f.read_text(encoding="utf-8"), read="databricks", error_level=sqlglot.ErrorLevel.RAISE) if s]
        bad = [s.sql(dialect="databricks")[:80] for s in stmts if isinstance(s, exp.Command)]
        if bad:
            raise ValueError(f"unparsed statement(s): {bad}")
    except Exception as e:  # report every file, then fail
        failed += 1
        print(f"FAIL {f}: {e}")
print(f"check-ddl: {len(files) - failed}/{len(files)} file(s) parse as Databricks SQL")
sys.exit(1 if failed else 0)
