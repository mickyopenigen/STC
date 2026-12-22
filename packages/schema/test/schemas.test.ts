import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as v from '../dist/validators.js';
import type { Validator } from '../dist/validators.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixtures are mutated freely
type Doc = any;
const fixture = (name: string): Doc =>
  JSON.parse(readFileSync(new URL(`./fixtures/valid/${name}.json`, import.meta.url), 'utf8'));

/** [why it is invalid, mutation of the valid fixture, instancePath the error must point at] */
type Invalid = [string, (d: Doc) => void, string];

const suites: Record<string, { validate: Validator<unknown>; invalid: Invalid[]; fixture?: () => Doc }> = {
  model: {
    validate: v.validateModel,
    invalid: [
      ['physical layer on an object (D46)', (d) => d.objects[1].layers.push('physical'), '/objects/1/layers/2'],
      ['two targets (D45)', (d) => d.settings.targets.push('snowflake'), '/settings/targets'],
      ['logicalType outside the closed set (D49)', (d) => (d.objects[0].attributes[0].logicalType = 'varchar'), '/objects/0/attributes/0/logicalType'],
      ['decimal without scale', (d) => delete d.objects[1].attributes[4].scale, '/objects/1/attributes/4'],
      ['length on a non-string', (d) => (d.objects[1].attributes[0].length = 10), '/objects/1/attributes/0'],
      ['SQL string instead of Expr (D51)', (d) => (d.objects[1].attributes[3].applicableWhen = "status = 'CLOSED'"), '/objects/1/attributes/3/applicableWhen'],
      ['unknown Expr op', (d) => (d.objects[1].rules[0].expr.op = 'like'), '/objects/1/rules/0/expr'],
      ['object id without obj_ prefix', (d) => (d.objects[1].id = 'customer'), '/objects/1/id'],
      ['missing section', (d) => delete d.diagrams, ''],
      ['unknown top-level section', (d) => (d.layout = {}), ''],
      ['misspelt attribute field', (d) => (d.objects[0].attributes[0].nullabel = true), '/objects/0/attributes/0'],
      ['unstructured naming case (D48)', (d) => (d.settings.namingStandard.case = 'kebab'), '/settings/namingStandard/case'],
      ['$schema for another document kind', (d) => (d.$schema = 'https://schemas.stc.invalid/registry.schema.v1.json'), '/$schema'],
      ['major formatVersion 2', (d) => (d.formatVersion = '2.0'), '/formatVersion'],
      ['physical column id without table slug (D47)', (d) => (d.physical[0].columns[0].id = 'col_address_id'), '/physical/0/columns/0/id'],
      ['non-integer layout coordinate', (d) => (d.diagrams[0].nodes[0].x = 10.5), '/diagrams/0/nodes/0/x'],
      ['bridge pattern on an object', (d) => (d.objects[1].physicalization.pattern = 'bridge'), '/objects/1/physicalization/pattern'],
      ['object pattern on a relationship', (d) => (d.relationships[0].physicalization.pattern = '1:1'), '/relationships/0/physicalization/pattern'],
      ['scd2 is no longer a pattern; history is a modifier (D68)', (d) => (d.objects[1].physicalization.pattern = 'scd2'), '/objects/1/physicalization/pattern'],
      ['history type outside the enum (D68)', (d) => (d.objects[1].physicalization.history = 'scd1'), '/objects/1/physicalization/history'],
      ['boolean history in a written file; only the upgrade reads it (D68)', (d) => (d.objects[1].physicalization.history = true), '/objects/1/physicalization/history'],
      ['cross-model relationship endpoint', (d) => (d.relationships[0].to = 'product:obj_account'), '/relationships/0/to'],
      ['cross-model supertype', (d) => (d.objects[1].supertype = 'product:obj_account'), '/objects/1/supertype'],
      ['fkOf naming a registry link (D43)', (d) => (d.objects[1].attributes[0].fkOf = { relationship: 'lnk_holds' }), '/objects/1/attributes/0/fkOf/relationship'],
      ['non-boolean relationship optionality (D58)', (d) => (d.relationships[0].toOptional = 'yes'), '/relationships/0/toOptional'],
      ['VVL value without code', (d) => delete d.vvls[0].values[0].code, '/vvls/0/values/0'],
    ],
  },
  registry: {
    validate: v.validateRegistry,
    invalid: [
      ['link physicalization without owner (D44)', (d) => delete d.links[0].physicalization.owner, '/links/0/physicalization'],
      ['unqualified link endpoint', (d) => (d.links[0].from = 'obj_customer'), '/links/0/from'],
      ['link id without lnk_ prefix (D47)', (d) => (d.links[0].id = 'holds'), '/links/0/id'],
      ['non-boolean link optionality (D58)', (d) => (d.links[0].fromOptional = 1), '/links/0/fromOptional'],
      ['absolute model path', (d) => (d.models[0].path = '/customer/customer.model.json'), '/models/0/path'],
      ['absolute DQ path (D37)', (d) => (d.models[1].dq = '/product/product.dq.json'), '/models/1/dq'],
    ],
  },
  ontology: {
    validate: v.validateOntology,
    invalid: [
      ['missing formatVersion', (d) => delete d.formatVersion, ''],
      ['unknown section', (d) => (d.glossary = []), ''],
      ['term id without trm_ prefix (D59)', (d) => (d.terms[0].id = 'term_outstanding_balance'), '/terms/0/id'],
      ['status outside the closed set', (d) => (d.rules[0].status = 'approved'), '/rules/0/status'],
      ['assertion without provenance', (d) => delete d.concepts[0].provenance, '/concepts/0'],
      ['provenance without createdAt', (d) => delete d.metrics[0].provenance.createdAt, '/metrics/0/provenance'],
      ['createdAt not UTC', (d) => (d.metrics[0].provenance.createdAt = '2026-12-02T10:15:00+01:00'), '/metrics/0/provenance/createdAt'],
      ['evidence hash not sha256 hex', (d) => (d.metrics[0].provenance.evidence[0].resultHash = 'abc'), '/metrics/0/provenance/evidence/0/resultHash'],
      ['SQL string as a rule (D51)', (d) => (d.rules[0].expr = 'principal > 0'), '/rules/0/expr'],
      ['empty join path', (d) => (d.joinPaths[0].via = []), '/joinPaths/0/via'],
      ['synonym pointing at a concept', (d) => (d.synonyms[0].term = 'cpt_loan'), '/synonyms/0/term'],
    ],
  },
  'ontology (P0 stub file)': {
    validate: v.validateOntology,
    fixture: () => ({ formatVersion: '1.0', terms: [] }),
    invalid: [['non-array section', (d) => (d.terms = {}), '/terms']],
  },
  'ontology-ops': {
    validate: v.validateOntologyOps,
    invalid: [
      ['unknown op', (d) => (d[0].op = 'addGlossary'), '/0'],
      ['add without provenance', (d) => delete d[3].provenance, '/3'],
      ['add with an unknown field', (d) => (d[3].colour = 'red'), '/3'],
      ['setStatus on a model id', (d) => (d[9].id = 'obj_loan'), '/9/id'],
      ['provenance source outside the closed set', (d) => (d[4].provenance.source = 'llm'), '/4/provenance/source'],
    ],
  },
  dq: {
    validate: v.validateDq,
    invalid: [
      ['missing scenarios section', (d) => delete d.scenarios, ''],
      ['expectation id without exp_ prefix (D59)', (d) => (d.expectations[0].id = 'loan_id_not_null'), '/expectations/0/id'],
      ['unknown check kind', (d) => (d.expectations[0].check.kind = 'like'), '/expectations/0/check'],
      ['range without bounds', (d) => (delete d.expectations[2].check.min, delete d.expectations[2].check.max), '/expectations/2/check'],
      ['severity info', (d) => (d.expectations[0].severity = 'info'), '/expectations/0/severity'],
      ['source outside the closed set', (d) => (d.expectations[0].source = 'llm'), '/expectations/0/source'],
      ['SQL string as applicableWhen (D51)', (d) => (d.expectations[5].applicableWhen = "product_type = 'MORTGAGE'"), '/expectations/5/applicableWhen'],
      ['referential on an attribute', (d) => (d.expectations[6].check.relationship = 'att_loan_id'), '/expectations/6/check/relationship'],
      ['aggregate without cmp', (d) => delete d.expectations[8].check.cmp, '/expectations/8/check'],
      ['scenario id without scn_ prefix (D59)', (d) => (d.scenarios[0].id = 'matured_loan'), '/scenarios/0/id'],
      ['scenario kind outside valid|edge|violation', (d) => (d.scenarios[0].kind = 'happy'), '/scenarios/0/kind'],
      ['coverage without a target', (d) => (d.scenarios[0].coverage = {}), '/scenarios/0/coverage'],
      ['coverage share above 1', (d) => (d.scenarios[1].coverage.minShare = 1.5), '/scenarios/1/coverage/minShare'],
      ['dependency on an expectation', (d) => (d.scenarios[2].dependsOn = ['exp_loan_id_unique']), '/scenarios/2/dependsOn/0'],
    ],
  },
  'dq-ops': {
    validate: v.validateDqOps,
    invalid: [
      ['unknown op', (d) => (d[0].op = 'updateExpectation'), '/0'],
      ['addExpectation without check', (d) => delete d[0].check, '/0'],
      ['addScenario without coverage', (d) => delete d[2].coverage, '/2'],
      ['remove without id', (d) => delete d[1].id, '/1'],
    ],
  },
  question: {
    validate: v.validateQuestionSet,
    invalid: [
      ['question id without qst_ prefix (D59)', (d) => (d.questions[0].id = 'q1'), '/questions/0/id'],
      ['neither referenceQuery nor scenarioSpec', (d) => delete d.questions[0].referenceQuery, '/questions/0'],
      ['both referenceQuery and scenarioSpec', (d) => (d.questions[1].referenceQuery = 'select 1'), '/questions/1'],
      ['unqualified scenario ref', (d) => (d.questions[1].scenarioSpec.scenario = 'scn_matured_loan_with_balance'), '/questions/1/scenarioSpec/scenario'],
      ['unknown aggregation', (d) => (d.questions[1].scenarioSpec.aggregation = 'median'), '/questions/1/scenarioSpec/aggregation'],
      ['answer cell is an object', (d) => (d.questions[0].expectedAnswer.rows[0][1] = {}), '/questions/0/expectedAnswer/rows/0/1'],
    ],
  },
  'cogitator-manifest': {
    validate: v.validateCogitatorManifest,
    invalid: [
      ['missing seed', (d) => delete d.seed, ''],
      ['model hash not sha256 hex', (d) => (d.models[0].modelHash = 'abc'), '/models/0/modelHash'],
      ['unknown format', (d) => (d.format = 'json'), '/format'],
      ['achieved share above 1', (d) => (d.coverage[0].achievedShare = 2), '/coverage/0/achievedShare'],
    ],
  },
  ledger: {
    validate: v.validateLedger,
    invalid: [
      ['unqualified object', (d) => (d[0].object = 'obj_loan'), '/0/object'],
      ['negative row index', (d) => (d[0].row = -1), '/0/row'],
      ['missing violations', (d) => delete d[0].violations, '/0'],
      ['duplicate scenario', (d) => d[0].scenarios.push('product:scn_mortgage'), '/0/scenarios'],
    ],
  },
  'model-ops': {
    validate: v.validateModelOps,
    invalid: [
      ['unknown op (no physical ops exist, D23)', (d) => (d[0].op = 'addPhysicalColumn'), '/0'],
      ['addObject with the physical layer', (d) => (d[0].layers = ['physical']), '/0/layers/0'],
      ['object physicalization pattern on a relationship', (d) => (d[19].physicalization = { pattern: '1:1' }), '/19/physicalization'],
      ['unset of an unknown field', (d) => (d[4].unset = ['colour']), '/4/unset/0'],
      ['negative move index', (d) => (d[6].index = -1), '/6/index'],
      ['updateDiagram with an empty set', (d) => (d[23].set = {}), '/23/set'],
      ['catalog name with a period (D74)', (d) => (d.at(-1).set.ddl.catalog = 'a.b'), '/31/set/ddl/catalog'],
      ['duplicate object tag (D66)', (d) => (d[4].set.tags = ['core', 'core']), '/4/set/tags'],
      ['tag with surrounding whitespace (D66)', (d) => (d[22].tags = [' core']), '/22/tags/0'],
    ],
  },
  'registry-ops': {
    validate: v.validateRegistryOps,
    invalid: [
      ['addLink without cardinality', (d) => delete d[1].cardinality, '/1'],
      ['non-boolean addLink optionality (D58)', (d) => (d[1].toOptional = null), '/1/toOptional'],
      ['empty addModel DQ path', (d) => (d[0].dq = ''), '/0/dq'],
    ],
  },
  'cli-result': {
    validate: v.validateCliResult,
    invalid: [
      ['exit code outside 0-3', (d) => (d.exitCode = 4), '/exitCode'],
      ['diagnostic without objectId', (d) => delete d.diagnostics[0].objectId, '/diagnostics/0'],
      ['lower-case error code', (d) => (d.diagnostics[0].code = 'ref_dangling'), '/diagnostics/0/code'],
    ],
  },
};

describe.each(Object.entries(suites))('%s schema', (name, { validate, invalid, fixture: own }) => {
  const load = own ?? (() => fixture(name));
  it('accepts the valid fixture', () => {
    const ok = validate(load());
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it.each(invalid)('rejects: %s', (_why, mutate, path) => {
    const doc = load();
    mutate(doc);
    expect(validate(doc)).toBe(false);
    expect(validate.errors?.map((e) => e.instancePath)).toContain(path);
  });
});

describe('command input schemas', () => {
  const inputs: Record<string, unknown> = fixture('commands');
  const validators = v as unknown as Record<string, Validator<unknown>>;
  const validatorFor = (cmd: string) => validators[`validate${cmd[0]!.toUpperCase()}${cmd.slice(1)}Input`]!;

  it('has a valid fixture for every command', () => {
    expect(Object.keys(inputs).sort()).toEqual(Object.keys(v.schemas.commands.$defs as object).sort());
  });

  it.each(Object.entries(inputs))('accepts %s', (cmd, input) => {
    const validate = validatorFor(cmd);
    expect(validate(input), JSON.stringify(validate.errors)).toBe(true);
  });

  it.each([
    ['validate', {}, ''],
    ['physicalize', { check: true }, ''],
    ['schema', { name: 'context' }, '/name'],
    ['add', { kind: 'table', file: 'a.model.json' }, ''],
    ['diff', { a: 'x', b: 'y', format: 'pdf' }, '/format'],
    ['registryLink', { from: 'customer:obj_customer', to: 'product:obj_account', relationship: 'holds', cardinality: 'M:N', owner: 'customer' }, ''],
    ['apply', { file: 'a.model.json', ops: 'ops.json', json: true }, ''],
    ['cogitator', { registry: true, rows: 0, seed: 's', out: 'o' }, '/rows'],
    ['cogitator', { rows: 10, seed: 's', out: 'o' }, ''],
    ['dqCheck', {}, ''],
    ['query', { data: 'o', sql: '' }, '/sql'],
    ['dqAddExpectation', { file: 'a.dq.json', op: { op: 'addExpectation', name: 'x' } }, '/op'],
    ['noosphereAddTerm', { file: 'a.ontology.json', op: { op: 'addTerm', name: 'x' } }, '/op'],
  ])('rejects %s %j', (cmd, input, path) => {
    const validate = validatorFor(cmd);
    expect(validate(input)).toBe(false);
    expect(validate.errors?.map((e) => e.instancePath)).toContain(path);
  });
});

describe('ops schema', () => {
  // update*.unset lists are hand-maintained; keep them equal to the settable fields.
  it.each([
    ['updateObjectOp', 'objectFields'],
    ['updateAttributeOp', 'attributeFields'],
    ['updateVvlValueOp', 'vvlValueFields'],
  ])('%s.unset covers every key of %s', (op, fields) => {
    const ops = v.schemas.ops as Doc;
    const model = v.schemas.model as Doc;
    expect(ops.$defs[op].properties.unset.items.enum).toEqual(Object.keys(model.$defs[fields].properties).sort());
  });

  it('every model op in the P0 list has a fixture', () => {
    const ops = fixture('model-ops') as { op: string }[];
    const declared = (v.schemas.ops as Doc).$defs.modelOp.oneOf.length;
    expect(new Set(ops.map((o) => o.op)).size).toBe(declared);
  });
});

describe.each([
  ['dq', 'dqOp', 'dq-ops'],
  ['ontology', 'ontologyOp', 'ontology-ops'],
] as const)('%s op schema', (schema, union, fixtureName) => {
  const defs = (v.schemas[schema] as Doc).$defs;
  const ops: string[] = defs[union].oneOf.map((o: Doc) => o.$ref.slice('#/$defs/'.length));

  it('every op has a fixture', () => {
    expect(new Set((fixture(fixtureName) as { op: string }[]).map((o) => o.op)).size).toBe(ops.length);
  });

  // Each add op wraps an entity's *Fields def; its own keys must be the entity's keys plus `op`.
  it.each(ops.filter((op) => op.startsWith('add')))('%s matches its entity', (op) => {
    const entity = Object.values(defs as Record<string, Doc>).find((d) => !d.properties?.op && d.allOf?.[0].$ref === defs[op].allOf[0].$ref);
    expect(entity, op).toBeDefined();
    expect(Object.keys(defs[op].properties).filter((k) => k !== 'op')).toEqual(Object.keys(entity.properties));
  });
});
