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

const suites: Record<string, { validate: Validator<unknown>; invalid: Invalid[] }> = {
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
      ['scd2 pattern on a relationship', (d) => (d.relationships[0].physicalization.pattern = 'scd2'), '/relationships/0/physicalization/pattern'],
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
      ['non-empty section in the P0 stub', (d) => d.terms.push({ id: 'x' }), '/terms'],
      ['missing formatVersion', (d) => delete d.formatVersion, ''],
    ],
  },
  'model-ops': {
    validate: v.validateModelOps,
    invalid: [
      ['unknown op (no physical ops exist, D23)', (d) => (d[0].op = 'addPhysicalColumn'), '/0'],
      ['addObject with the physical layer', (d) => (d[0].layers = ['physical']), '/0/layers/0'],
      ['object physicalization pattern on a relationship', (d) => (d[19].physicalization = { pattern: 'scd2' }), '/19/physicalization'],
      ['unset of an unknown field', (d) => (d[4].unset = ['colour']), '/4/unset/0'],
      ['negative move index', (d) => (d[6].index = -1), '/6/index'],
      ['updateDiagram without a name', (d) => (d[23].set = {}), '/23/set'],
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

describe.each(Object.entries(suites))('%s schema', (name, { validate, invalid }) => {
  it('accepts the valid fixture', () => {
    const ok = validate(fixture(name));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it.each(invalid)('rejects: %s', (_why, mutate, path) => {
    const doc = fixture(name);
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
    ['schema', { name: 'dq' }, '/name'],
    ['add', { kind: 'table', file: 'a.model.json' }, ''],
    ['diff', { a: 'x', b: 'y', format: 'markdown' }, '/format'],
    ['registryLink', { from: 'customer:obj_customer', to: 'product:obj_account', relationship: 'holds', cardinality: 'M:N', owner: 'customer' }, ''],
    ['apply', { file: 'a.model.json', ops: 'ops.json', json: true }, ''],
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
