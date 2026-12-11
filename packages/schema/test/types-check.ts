// Compiled by `tsc -p tsconfig.json` during build: proves dist/*.d.ts compile and fit real documents.
import { validateModel } from '../dist/validators.js';
import type { CliResult, Expr, ModelDoc, ModelOp, RegistryDoc } from '../dist/validators.js';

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

export function modelId(x: unknown): string | undefined {
  return validateModel(x) ? x.model.id : undefined;
}
