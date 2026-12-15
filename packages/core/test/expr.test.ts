import { schemas, type Expr } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { evaluateExpr, type Scalar } from '../src/index.js';

const row: Record<string, Scalar | null> = {
  att_status: 'CLOSED',
  att_balance: 100,
  att_limit: 250,
  att_start_date: '2024-01-31',
  att_maturity_date: '2029-01-31',
  att_active: true,
  att_notional: null,
  'product:att_rate': 4.5,
};
const lookup = (attr: string): Scalar | null | undefined => row[attr];

const T: Expr = { op: 'eq', left: { value: 1 }, right: { value: 1 } };
const F: Expr = { op: 'eq', left: { value: 1 }, right: { value: 2 } };
const U: Expr = { op: 'eq', left: { attr: 'att_notional' }, right: { value: 1 } };

// [label, expr, expected]; null = SQL UNKNOWN
const cases: [string, Expr, boolean | null][] = [
  ['eq attr/value', { op: 'eq', left: { attr: 'att_status' }, right: { value: 'CLOSED' } }, true],
  ['ne attr/value', { op: 'ne', left: { attr: 'att_status' }, right: { value: 'CLOSED' } }, false],
  ['lt numbers', { op: 'lt', left: { attr: 'att_balance' }, right: { attr: 'att_limit' } }, true],
  ['le equal numbers', { op: 'le', left: { attr: 'att_balance' }, right: { value: 100 } }, true],
  ['gt ISO dates as strings', { op: 'gt', left: { attr: 'att_maturity_date' }, right: { attr: 'att_start_date' } }, true],
  ['ge false', { op: 'ge', left: { attr: 'att_balance' }, right: { attr: 'att_limit' } }, false],
  ['cross-model attr', { op: 'gt', left: { attr: 'product:att_rate' }, right: { value: 4 } }, true],
  ['booleans', { op: 'eq', left: { attr: 'att_active' }, right: { value: true } }, true],
  ['strings order by code unit', { op: 'lt', left: { value: 'Z' }, right: { value: 'a' } }, true],
  ['compare with NULL is UNKNOWN', { op: 'ne', left: { attr: 'att_notional' }, right: { value: 0 } }, null],
  ['missing attr is NULL', { op: 'eq', left: { attr: 'att_unknown' }, right: { value: 0 } }, null],
  ['mixed types are not equal', { op: 'eq', left: { value: '1' }, right: { value: 1 } }, false],
  ['mixed types are not ordered', { op: 'lt', left: { value: '1' }, right: { value: 2 } }, null],
  ['in: member', { op: 'in', left: { attr: 'att_status' }, values: ['OPEN', 'CLOSED'] }, true],
  ['in: not a member', { op: 'in', left: { attr: 'att_balance' }, values: [1, 2] }, false],
  ['in: NULL is UNKNOWN', { op: 'in', left: { attr: 'att_notional' }, values: [1] }, null],
  ['isNull: NULL', { op: 'isNull', arg: { attr: 'att_notional' } }, true],
  ['isNull: value', { op: 'isNull', arg: { attr: 'att_status' } }, false],
  ['not', { op: 'not', arg: T }, false],
  ['not UNKNOWN', { op: 'not', arg: U }, null],
  ['and: all true', { op: 'and', args: [T, T] }, true],
  ['and: false beats UNKNOWN', { op: 'and', args: [U, F] }, false],
  ['and: UNKNOWN', { op: 'and', args: [T, U] }, null],
  ['or: true beats UNKNOWN', { op: 'or', args: [U, T] }, true],
  ['or: UNKNOWN', { op: 'or', args: [F, U] }, null],
  ['or: all false', { op: 'or', args: [F] }, false],
];

describe('evaluateExpr', () => {
  it.each(cases)('%s', (_label, e, expected) => {
    expect(evaluateExpr(e, lookup)).toBe(expected);
  });

  it('covers every Expr op in the schema', () => {
    const variants = (schemas.model.$defs as { expr: { oneOf: { properties: { op: { enum?: string[]; const?: string } } }[] } }).expr.oneOf;
    const schemaOps = variants.flatMap((v) => v.properties.op.enum ?? [v.properties.op.const!]).sort();
    expect([...new Set(cases.map(([, e]) => e.op))].sort()).toEqual(schemaOps);
  });
});
