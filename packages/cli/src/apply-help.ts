// What `stc apply --help` adds to the options: worked examples, and every op with its fields.
import { describeOps, type OpSummary } from '@stc/core';
import { Help } from 'commander';

/** Exported so that a test applies each of them. */
export const APPLY_EXAMPLES: { title: string; ops: object[] }[] = [
  { title: 'Rename an attribute (stc rename does this by name)', ops: [{ op: 'updateAttribute', id: 'att_full_name', set: { name: 'Customer name' } }] },
  { title: 'Link two objects', ops: [{ op: 'addRelationship', name: 'holds', from: 'obj_customer', to: 'obj_loan', cardinality: '1:N' }] },
  {
    title: 'Add a code list and use it for an attribute',
    ops: [
      { op: 'addVvl', id: 'vvl_loan_status', name: 'Loan status', values: [{ code: 'OPEN', label: 'Open' }, { code: 'CLOSED', label: 'Closed' }] },
      { op: 'assignVvl', attributeId: 'att_status', vvlRef: 'vvl_loan_status' },
    ],
  },
];

const fields = ({ required, optional, inside }: OpSummary): string =>
  [...required, ...optional.map((f) => `[${f}]`)].join(' ') + (inside ? `; ${inside.key} takes ${inside.names.join(', ')}` : '');

export function applyHelp(): string {
  const help = new Help();
  const list = (ops: OpSummary[]): string[] => {
    const width = Math.max(...ops.map((o) => o.op.length));
    return ops.map((o) => help.formatItem(o.op, width, fields(o), help));
  };
  return [
    '\nThe ops file is a JSON array. The whole batch is applied, or nothing. stc show <file> lists the IDs.',
    ...APPLY_EXAMPLES.map(({ title, ops }) => `\n${title}:\n  [\n${ops.map((o) => `    ${JSON.stringify(o)}`).join(',\n')}\n  ]`),
    '\nOperations on a model, with [optional] fields; unset takes a list of field names to clear:',
    ...list(describeOps('model')),
    '\nOperations on registry.json:',
    ...list(describeOps('registry')),
    '\nstc schema ops prints the exact format of every field.',
  ].join('\n');
}
