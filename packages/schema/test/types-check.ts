// Compiled by `tsc -p tsconfig.json` during build: proves dist/*.d.ts compile and fit real documents.
import { validateModel } from '../dist/validators.js';
import type {
  CliResult,
  CogitatorManifest,
  DqDoc,
  DqOp,
  Expr,
  Ledger,
  ModelDoc,
  ModelOp,
  OntologyDoc,
  OntologyOp,
  QuestionSet,
  RegistryDoc,
} from '../dist/validators.js';

export const rule: Expr = {
  op: 'gt',
  left: { attr: 'att_maturity_date' },
  right: { attr: 'att_start_date' },
};

export const model: ModelDoc = {
  $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
  formatVersion: '1.0',
  model: { id: 'product', name: 'Product' },
  settings: { targets: ['databricks'], namingStandard: { case: 'snake', maxLength: 64 } },
  imports: [{ model: 'reference', vvls: ['vvl_currency'] }],
  vvls: [],
  objects: [
    {
      id: 'obj_loan',
      name: 'Loan',
      layers: ['logical'],
      attributes: [{ id: 'att_principal', name: 'Principal', logicalType: 'decimal', precision: 18, scale: 2 }],
      rules: [{ name: 'Maturity after start', expr: rule }],
      physicalization: { pattern: '1:1', params: { columns: [{ attr: 'att_principal', physicalType: 'DECIMAL(18,2)' }] } },
    },
  ],
  relationships: [],
  physical: [],
  diagrams: [],
};

export const ops: ModelOp[] = [
  { op: 'addObject', name: 'Account', layers: ['logical'] },
  { op: 'setPhysicalization', target: 'obj_loan', physicalization: null },
];

// @ts-expect-error objects never carry the physical layer (D46)
export const badOp: ModelOp = { op: 'addObject', name: 'Account', layers: ['physical'] };

export const registry: RegistryDoc = {
  formatVersion: '1.0',
  models: [{ id: 'product', path: 'product/product.model.json' }],
  links: [],
};

export const result: CliResult = { ok: true, exitCode: 0, diagnostics: [], writes: [] };

export const dq: DqDoc = {
  formatVersion: '1.0',
  model: 'product',
  expectations: [{ id: 'exp_loan_id_not_null', name: 'Loan id not null', severity: 'error', source: 'generated', check: { kind: 'notNull', attr: 'att_loan_id' } }],
  scenarios: [{ id: 'scn_mortgage', name: 'Mortgage', kind: 'valid', object: 'obj_loan', source: 'human', coverage: { minShare: 0.2 }, predicate: rule }],
};

// @ts-expect-error check kinds are a closed union
export const badCheck: DqOp = { op: 'addExpectation', name: 'x', severity: 'error', source: 'human', check: { kind: 'like', attr: 'att_loan_id' } };

export const ontology: OntologyDoc = {
  formatVersion: '1.0',
  terms: [{ id: 'trm_exposure', name: 'Exposure', status: 'proposed', provenance: { source: 'agent', env: 'dev', createdAt: '2026-12-02T10:15:00Z' } }],
};

// @ts-expect-error stored assertions carry createdAt
export const badTerm: OntologyDoc = { formatVersion: '1.0', terms: [{ id: 'trm_x', name: 'X', status: 'proposed', provenance: { source: 'agent', env: 'dev' } }] };

export const ontologyOps: OntologyOp[] = [
  { op: 'addTerm', name: 'Exposure', provenance: { source: 'agent', env: 'dev' } },
  { op: 'setStatus', id: 'trm_exposure', status: 'validated' },
];

export const questions: QuestionSet = {
  formatVersion: '1.0',
  questions: [{ id: 'qst_matured', canonicalQuestion: 'Principal on matured loans?', scenarioSpec: { scenario: 'product:scn_matured', aggregation: 'sum', measure: 'att_principal' } }],
};

export const ledger: Ledger = [{ object: 'product:obj_loan', row: 0, scenarios: [], violations: [] }];

export const manifest: CogitatorManifest = { formatVersion: '1.0', engineVersion: '0.1.0', seed: 's', rows: 1, includeViolations: false, format: 'csv', models: [], coverage: [] };

export function modelId(x: unknown): string | undefined {
  return validateModel(x) ? x.model.id : undefined;
}
