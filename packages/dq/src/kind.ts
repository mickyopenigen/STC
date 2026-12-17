import { diag, schemaDiagnostics, uniqueId, type Diagnostic, type DocumentKind, type OpDef, type OpFamily } from '@stc/core';
import { validateDq, type DqDoc, type DqOp, type Expectation, type Scenario } from '@stc/schema';
import { checkSatisfiable } from './check.js';
import { withoutOp as without } from './seed.js';

type Def<K extends DqOp['op']> = OpDef<DqDoc, Extract<DqOp, { op: K }>, DqOp>;

const ids = (doc: DqDoc): Set<string> => new Set([...doc.expectations.map((e) => e.id), ...doc.scenarios.map((s) => s.id)]);
const taken = (path: string, id: string): Diagnostic[] => [
  diag('OP_ID_TAKEN', path, id, `${id} already exists.`, `Remove ${id} first, or choose another ID (omit id to derive one).`),
];
const notFound = (path: string, id: string, what: string): Diagnostic[] => [
  diag('OP_TARGET_NOT_FOUND', path, id, `No ${what} ${id}.`, `Check the ID with stc show, or add ${id} earlier in the batch.`),
];

const addExpectation: Def<'addExpectation'> = {
  op: 'addExpectation',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('exp', op.name, ids(doc)) }),
  validate: (doc, op) => (ids(doc).has(op.id!) ? taken('/expectations', op.id!) : []),
  apply: (doc, op) => ({ ...doc, expectations: [...doc.expectations, without(op) as Expectation] }),
  inverse: (_doc, op) => [{ op: 'removeExpectation', id: op.id! }],
};

const removeExpectation: Def<'removeExpectation'> = {
  op: 'removeExpectation',
  validate: (doc, op) => (doc.expectations.some((e) => e.id === op.id) ? [] : notFound('/expectations', op.id, 'expectation')),
  apply: (doc, op) => ({ ...doc, expectations: doc.expectations.filter((e) => e.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addExpectation', ...doc.expectations.find((e) => e.id === op.id)! }],
};

const addScenario: Def<'addScenario'> = {
  op: 'addScenario',
  resolve: (doc, op) => (op.id ? op : { ...op, id: uniqueId('scn', op.name, ids(doc)) }),
  validate: (doc, op) => (ids(doc).has(op.id!) ? taken('/scenarios', op.id!) : []),
  apply: (doc, op) => ({ ...doc, scenarios: [...doc.scenarios, without(op) as Scenario] }),
  inverse: (_doc, op) => [{ op: 'removeScenario', id: op.id! }],
};

/** Rejected while another scenario depends on it. */
const removeScenario: Def<'removeScenario'> = {
  op: 'removeScenario',
  validate(doc, op) {
    if (!doc.scenarios.some((s) => s.id === op.id)) return notFound('/scenarios', op.id, 'scenario');
    const users = doc.scenarios.filter((s) => s.dependsOn?.includes(op.id)).map((s) => s.id);
    if (!users.length) return [];
    const fix = { title: `Remove ${users.join(', ')}, then ${op.id}`, ops: [...users.map((id) => ({ op: 'removeScenario', id })), op] };
    return [diag('OP_STILL_REFERENCED', '/scenarios', op.id, `${op.id} is still a dependency of ${users.join(', ')}.`, `Remove ${users.join(', ')} (removeScenario) earlier in the batch.`, [fix])];
  },
  apply: (doc, op) => ({ ...doc, scenarios: doc.scenarios.filter((s) => s.id !== op.id) }),
  inverse: (doc, op) => [{ op: 'addScenario', ...doc.scenarios.find((s) => s.id === op.id)! }],
};

const dqOps: OpFamily<DqDoc, DqOp> = { addExpectation, removeExpectation, addScenario, removeScenario };

/**
 * `<model>.dq.json` (D37) for core's generic engine (load / applyOps / serialize / diff). References, check
 * shapes and satisfiability need the model: rules read it from `ctx.registry` and, without one, report
 * REF_CROSS_UNCHECKED on /model.
 */
export const dqKind: DocumentKind<DqDoc, DqOp> = {
  kind: 'dq',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateDq, v),
  sectionOrder: ['$schema', 'formatVersion', 'model', 'expectations', 'scenarios'],
  collections: [
    { pointer: '/expectations', idKey: 'id', order: 'byId' },
    { pointer: '/scenarios', idKey: 'id', order: 'byId' },
  ],
  normalize: (doc) => doc,
  ops: dqOps,
  rules: [
    {
      gates: ['apply', 'validate', 'check'],
      check(doc, ctx) {
        if (!ctx.registry) return [diag('REF_CROSS_UNCHECKED', '/model', null, `${doc.model} was not checked: no registry was given.`, `Run with --registry to check the DQ file against model ${doc.model}.`)];
        const model = ctx.registry.model(doc.model);
        if (!model) return [diag('REF_CROSS_UNRESOLVED', '/model', null, `Model ${doc.model} is not in the registry.`, `Register ${doc.model} (stc registry add), or fix the model ID.`)];
        return checkSatisfiable(model, doc, ctx.registry);
      },
    },
  ],
};

/** An empty DQ document for `modelId`, ready for seed ops. */
export function newDq(modelId: string): DqDoc {
  return { $schema: 'https://schemas.stc.invalid/dq.schema.v1.json', formatVersion: '1.0', model: modelId, expectations: [], scenarios: [] };
}
