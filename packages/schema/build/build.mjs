// Emits dist/validators.js (Ajv standalone, bundled so no runtime deps remain),
// dist/validators.d.ts and dist/types.d.ts (json-schema-to-typescript).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import { build } from 'esbuild';
import { compile } from 'json-schema-to-typescript';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const dist = new URL('../dist/', import.meta.url);
const HOST = 'https://schemas.stc.invalid/';

export const SCHEMA_NAMES = ['model', 'registry', 'ontology', 'ops', 'cli-result', 'commands', 'dq', 'question', 'cogitator-manifest', 'ledger'];
const schemas = Object.fromEntries(
  SCHEMA_NAMES.map((n) => [n, JSON.parse(readFileSync(new URL(`../src/${n}.schema.v1.json`, import.meta.url), 'utf8'))]),
);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// export name -> [schema $id ref, TS type name]
const exportsMap = {
  validateModel: [`${HOST}model.schema.v1.json`, 'ModelDoc'],
  validateRegistry: [`${HOST}registry.schema.v1.json`, 'RegistryDoc'],
  validateOntology: [`${HOST}ontology.schema.v1.json`, 'OntologyDoc'],
  validateModelOps: [`${HOST}ops.schema.v1.json#/$defs/modelOpBatch`, 'ModelOpBatch'],
  validateRegistryOps: [`${HOST}ops.schema.v1.json#/$defs/registryOpBatch`, 'RegistryOpBatch'],
  validateCliResult: [`${HOST}cli-result.schema.v1.json`, 'CliResult'],
  validateDq: [`${HOST}dq.schema.v1.json`, 'DqDoc'],
  validateDqOps: [`${HOST}dq.schema.v1.json#/$defs/dqOpBatch`, 'DqOpBatch'],
  validateOntologyOps: [`${HOST}ontology.schema.v1.json#/$defs/ontologyOpBatch`, 'OntologyOpBatch'],
  validateQuestionSet: [`${HOST}question.schema.v1.json`, 'QuestionSet'],
  validateCogitatorManifest: [`${HOST}cogitator-manifest.schema.v1.json`, 'CogitatorManifest'],
  validateLedger: [`${HOST}ledger.schema.v1.json`, 'Ledger'],
};
for (const [key, def] of Object.entries(schemas.commands.$defs)) {
  exportsMap[`validate${cap(key)}Input`] = [`${HOST}commands.schema.v1.json#/$defs/${key}`, def.title];
}

// 1. Validators
const ajv = new Ajv2020({ code: { source: true, esm: true }, allErrors: true, discriminator: true, strict: true, strictRequired: false, allowUnionTypes: true, inlineRefs: false });
for (const s of Object.values(schemas)) ajv.addSchema(s);
const refs = Object.fromEntries(Object.entries(exportsMap).map(([name, [ref]]) => [name, ref]));
const contents = `${standaloneCode(ajv, refs)}\nexport const schemas = ${JSON.stringify(schemas)};\n`;

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
await build({
  stdin: { contents, resolveDir: pkgDir, sourcefile: 'validators.js' },
  bundle: true, // inlines ajv/dist/runtime/* helpers
  format: 'esm',
  platform: 'neutral',
  legalComments: 'none',
  minify: true,
  outfile: fileURLToPath(new URL('validators.js', dist)),
});

// 2. Types: one root that references every schema, so shared $defs are declared once.
const tsRoot = {
  title: 'StcSchemas',
  type: 'object',
  // Every validator target too, so $defs no schema root reaches (e.g. dq op batches) still get a type.
  properties: Object.fromEntries([
    ...SCHEMA_NAMES.map((n) => [n, { $ref: `${HOST}${n}.schema.v1.json` }]),
    ...Object.entries(refs).map(([name, ref]) => [name, { $ref: ref }]),
  ]),
  additionalProperties: false,
};
// TS cannot express "at least one / exactly one of these keys": drop anyOf/oneOf-of-required for types only.
const tsSchemas = JSON.parse(JSON.stringify(schemas), (_k, v) => {
  for (const k of ['anyOf', 'oneOf']) if (v?.[k]?.every((b) => Object.keys(b).join() === 'required')) delete v[k];
  return v;
});
const types = await compile(tsRoot, 'StcSchemas', {
  bannerComment: '/* Generated from packages/schema/src/*.schema.v1.json. Do not edit. */',
  additionalProperties: false,
  unknownAny: true,
  format: true,
  $refOptions: {
    resolve: {
      stc: {
        order: 1,
        canRead: (f) => f.url.startsWith(HOST),
        read: (f) => tsSchemas[f.url.slice(HOST.length).replace(/\.schema\.v1\.json$/, '')],
      },
    },
  },
});
writeFileSync(new URL('types.d.ts', dist), types);

// 3. Declarations for the validators module.
const decl = [
  "import type * as T from './types.js';",
  "export type * from './types.js';",
  '',
  'export interface SchemaError { instancePath: string; schemaPath: string; keyword: string; params: Record<string, unknown>; message?: string }',
  'export interface Validator<D> { (data: unknown): data is D; errors?: SchemaError[] | null }',
  '',
  ...Object.entries(exportsMap).map(([name, [, type]]) => `export declare const ${name}: Validator<T.${type}>;`),
  '',
  `export type SchemaName = ${SCHEMA_NAMES.map((n) => `'${n}'`).join(' | ')};`,
  'export declare const schemas: Record<SchemaName, Record<string, unknown>>;',
  '',
].join('\n');
writeFileSync(new URL('validators.d.ts', dist), decl);
