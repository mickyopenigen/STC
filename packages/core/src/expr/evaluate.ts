import type { Expr, Operand } from '@stc/schema';

export type Scalar = string | number | boolean;

/** Value of an attribute ref (as written in the Expr, local or `<modelId>:att_…`) in the current row; null/undefined = NULL. */
export type AttrLookup = (attr: string) => Scalar | null | undefined;

/**
 * Evaluates an `Expr` (D51) with SQL three-valued logic, so it agrees with the DuckDB SQL DQ compiles to:
 * `null` is UNKNOWN. A NULL operand makes a comparison or `in` UNKNOWN; `and`/`or`/`not` follow Kleene logic.
 * Values of different JSON types are never equal and have no order; strings order by code unit.
 */
export function evaluateExpr(e: Expr, value: AttrLookup): boolean | null {
  const operand = (o: Operand): Scalar | null => ('attr' in o ? (value(o.attr) ?? null) : o.value);
  switch (e.op) {
    case 'and':
    case 'or': {
      const results = e.args.map((x) => evaluateExpr(x, value));
      const decisive = e.op === 'or';
      if (results.includes(decisive)) return decisive;
      return results.includes(null) ? null : !decisive;
    }
    case 'not': {
      const r = evaluateExpr(e.arg, value);
      return r === null ? null : !r;
    }
    case 'isNull':
      return operand(e.arg) === null;
    case 'in': {
      const l = operand(e.left);
      return l === null ? null : e.values.includes(l as string | number);
    }
    default: {
      const l = operand(e.left);
      const r = operand(e.right);
      if (l === null || r === null) return null;
      if (e.op === 'eq') return l === r;
      if (e.op === 'ne') return l !== r;
      if (typeof l !== typeof r) return null;
      if (e.op === 'lt') return l < r;
      if (e.op === 'le') return l <= r;
      if (e.op === 'gt') return l > r;
      return l >= r;
    }
  }
}
