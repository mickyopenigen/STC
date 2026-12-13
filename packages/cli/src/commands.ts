import { dirname, join } from 'node:path';
import {
  applyText,
  checkCanonical,
  load,
  modelKind,
  ontologyStubKind,
  parseJson,
  slugify,
  validateText,
  type RegistryView,
} from '@stc/core';
import {
  schemas,
  validateAddInput,
  validateApplyInput,
  validateInitInput,
  validateRegistryAddInput,
  validateRegistryLinkInput,
  validateRegistryListInput,
  validateSchemaInput,
  validateShowInput,
  validateValidateInput,
  type AddInput,
  type ApplyInput,
  type InitInput,
  type ModelDoc,
  type ModelObject,
  type RegistryAddInput,
  type RegistryDoc,
  type RegistryLinkInput,
  type RegistryListInput,
  type SchemaInput,
  type ShowInput,
  type ValidateInput,
} from '@stc/schema';
import {
  abs,
  fail,
  finish,
  inFile,
  kindOf,
  loadRegistry,
  registryPath,
  rel,
  usage,
  type CliDiagnostic,
  type CommandContext,
  type CommandResult,
  type CommandSpec,
} from './command.js';
import { HostError } from './host.js';
import { toJson } from './render.js';

const def = (name: string): object => (schemas.commands.$defs as Record<string, object>)[name]!;
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

// ── init ─────────────────────────────────────────────────────────────────────

export const init: CommandSpec<InitInput, { file: string; modelId: string }> = {
  name: 'init',
  inputSchema: def('init'),
  validateInput: validateInitInput,
  async run(input, { host }) {
    const id = slugify(input.name);
    const file = join(abs(host, input.dir ?? '.'), `${id}.model.json`);
    if (await host.exists(file)) return usage(`${rel(host, file)} already exists; refusing to overwrite it.`);
    const doc: ModelDoc = {
      $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
      formatVersion: '1.0',
      model: { id, name: input.name },
      settings: {},
      imports: [],
      vvls: [],
      objects: [],
      relationships: [],
      physical: [],
      diagrams: [],
    };
    // Through applyText with no ops: the same load -> validate -> serialize path as every other write.
    const r = applyText('model', JSON.stringify(doc), []);
    if (!r.ok) return fail(r.errors);
    await host.writeTextAtomic(file, r.text);
    return finish({ file: rel(host, file), modelId: id }, [], [rel(host, file)]);
  },
  renderHuman: (r) => (r.data ? `Created ${r.data.file} (model ${r.data.modelId}).` : ''),
};

// ── validate ─────────────────────────────────────────────────────────────────

export const validate: CommandSpec<ValidateInput, { files: string[] }> = {
  name: 'validate',
  inputSchema: def('validate'),
  validateInput: validateValidateInput,
  async run(input, { host }) {
    const file = input.file === undefined ? undefined : abs(host, input.file);
    // `stc validate registry.json` checks that registry and its models' links, like --registry.
    const regOpt = input.registry ?? (file && kindOf(file) === 'registry' ? file : undefined);
    const regPath = await registryPath(host, regOpt, file ? dirname(file) : host.cwd());
    let view: RegistryView | undefined;
    const targets: string[] = file ? [file] : [];
    const texts = new Map<string, string>();
    const diagnostics: CliDiagnostic[] = [];
    if (regPath) {
      const r = await loadRegistry(host, regPath);
      if (!r.ok) return finish({ files: [rel(host, regPath)] }, r.errors);
      view = r.reg.view;
      texts.set(regPath, r.reg.text);
      for (const [p, t] of r.reg.files) texts.set(p, t);
      if (!file) targets.push(regPath, ...r.reg.files.keys());
    }
    for (const path of targets) {
      const text = texts.get(path) ?? (await host.readText(path));
      const kind = kindOf(path);
      const found =
        kind === 'ontology' ? ontologyDiagnostics(text) : validateText(kind, text, { gate: 'validate', registry: view });
      diagnostics.push(...found.map(inFile(rel(host, path))));
    }
    const strict = (d: CliDiagnostic): CliDiagnostic =>
      input.strict && d.code === 'FMT_NOT_CANONICAL' ? { ...d, severity: 'error' } : d;
    return finish({ files: targets.map((p) => rel(host, p)) }, diagnostics.map(strict));
  },
  renderHuman: (r) => (r.ok && r.data ? `${r.data.files.length} file(s) valid.` : ''),
};

// shortcut: the P0 ontology kind is a stub with no rules, so validation is load + canonical check; P2's noosphere kind replaces this.
function ontologyDiagnostics(text: string): CliDiagnostic[] {
  const r = load(text, ontologyStubKind);
  return r.ok ? checkCanonical(text, r.doc, ontologyStubKind) : r.errors;
}

// ── show ─────────────────────────────────────────────────────────────────────

type ShowData = { model: ModelDoc } | { object: ModelObject };

export const show: CommandSpec<ShowInput, ShowData> = {
  name: 'show',
  inputSchema: def('show'),
  validateInput: validateShowInput,
  async run(input, { host }) {
    const file = abs(host, input.file);
    const r = load(await host.readText(file), modelKind);
    if (!r.ok) return fail(r.errors.map(inFile(rel(host, file))));
    if (input.object === undefined) return finish({ model: r.doc }, []);
    const object = r.doc.objects.find((o) => o.id === input.object);
    return object ? finish({ object }, []) : usage(`${rel(host, file)} has no object ${input.object}.`);
  },
  renderHuman(r) {
    if (!r.data) return '';
    const objects = 'model' in r.data ? r.data.model.objects : [r.data.object];
    const head = 'model' in r.data ? [`${r.data.model.model.name} (${r.data.model.model.id})`] : [];
    const lines = objects.flatMap((o) => [
      `${o.id}  ${o.name}  [${o.layers.join(', ')}]`,
      ...o.attributes.map((a) => `  ${a.id}  ${a.name}: ${a.logicalType}`),
    ]);
    const rels = 'model' in r.data ? r.data.model.relationships.map((x) => `${x.id}  ${x.from} -[${x.name} ${x.cardinality}]-> ${x.to}`) : [];
    return [...head, ...lines, ...rels].join('\n');
  },
};

// ── apply / add ──────────────────────────────────────────────────────────────

interface ApplyData {
  applied: unknown[];
  inverse: unknown[];
  changed: boolean;
  dryRun: boolean;
}

/** The registry a model edit is checked against: registry.json found by walking up, if any (ARCHITECTURE §8). */
async function discoveredView({ host }: CommandContext, file: string): Promise<RegistryView | undefined> {
  const found = await host.findUp('registry.json', dirname(file));
  if (!found || found === file) return undefined;
  const r = await loadRegistry(host, found);
  // A registry that does not load is reported by `stc validate`; edits then run unchecked (REF_CROSS_UNCHECKED).
  return r.ok ? r.reg.view : undefined;
}

async function applyOpsToFile(
  ctx: CommandContext,
  file: string,
  ops: unknown,
  dryRun: boolean,
  registry?: RegistryView,
): Promise<CommandResult<ApplyData>> {
  const kind = kindOf(file);
  if (kind === 'ontology') return usage('Ontology files have no ops in P0.');
  const r = applyText(kind, await ctx.host.readText(file), ops, {
    registry: registry ?? (kind === 'model' ? await discoveredView(ctx, file) : undefined),
  });
  if (!r.ok) return fail(r.errors.map(inFile(rel(ctx.host, file))));
  const write = r.changed && !dryRun;
  if (write) await ctx.host.writeTextAtomic(file, r.text);
  return finish({ applied: r.applied, inverse: r.inverse, changed: r.changed, dryRun }, [], write ? [rel(ctx.host, file)] : []);
}

const renderApplied = (r: CommandResult<ApplyData>): string =>
  r.data ? `${r.data.dryRun ? 'Dry run: ' : ''}${r.data.applied.length} op(s) applied${r.data.changed ? '' : ' (no change)'}.` : '';

export const apply: CommandSpec<ApplyInput, ApplyData> = {
  name: 'apply',
  inputSchema: def('apply'),
  validateInput: validateApplyInput,
  async run(input, ctx) {
    const opsFile = abs(ctx.host, input.ops);
    const parsed = parseJson(await ctx.host.readText(opsFile));
    if (!parsed.ok) return fail(parsed.errors.map(inFile(rel(ctx.host, opsFile))));
    return applyOpsToFile(ctx, abs(ctx.host, input.file), parsed.value, input.dryRun ?? false);
  },
  renderHuman: renderApplied,
};

function addOp(input: AddInput): object {
  switch (input.kind) {
    case 'entity':
      return defined({ op: 'addObject', id: input.id, name: input.name, layers: input.layers ?? ['logical'] });
    case 'attribute': {
      const fields = defined({ length: input.length, precision: input.precision, scale: input.scale });
      return defined({
        op: 'addAttribute',
        objectId: input.object,
        id: input.id,
        name: input.name,
        logicalType: input.logicalType,
        fields: Object.keys(fields).length ? fields : undefined,
      });
    }
    case 'vvl':
      return defined({ op: 'addVvl', id: input.id, name: input.name, values: input.values?.map((code) => ({ code })) });
    case 'rel':
      return defined({ op: 'addRelationship', id: input.id, name: input.name, from: input.from, to: input.to, cardinality: input.cardinality });
  }
}

export const add: CommandSpec<AddInput, ApplyData & { id: string }> = {
  name: 'add',
  inputSchema: def('add'),
  validateInput: validateAddInput,
  async run(input, ctx) {
    const r = await applyOpsToFile(ctx, abs(ctx.host, input.file), [addOp(input)], false);
    const id = (r.data?.applied[0] as { id?: string } | undefined)?.id;
    return r.data && id ? { ...r, data: { ...r.data, id } } : { ...r, data: undefined };
  },
  renderHuman: (r) => (r.data ? `Added ${r.data.id}.` : ''),
};

// ── registry ─────────────────────────────────────────────────────────────────

/** --registry, else registry.json found by walking up from the cwd. */
async function findRegistry({ host }: CommandContext, opt: string | undefined): Promise<string | undefined> {
  return opt === undefined ? host.findUp('registry.json', host.cwd()) : abs(host, opt);
}

const EMPTY_REGISTRY: RegistryDoc = {
  $schema: 'https://schemas.stc.invalid/registry.schema.v1.json',
  formatVersion: '1.0',
  models: [],
  links: [],
};

export const registryAdd: CommandSpec<RegistryAddInput, ApplyData & { registry: string }> = {
  name: 'registry add',
  inputSchema: def('registryAdd'),
  validateInput: validateRegistryAddInput,
  async run(input, ctx) {
    const found = await findRegistry(ctx, input.registry);
    const path = found ?? abs(ctx.host, 'registry.json');
    // Registering a file that is not there would make the registry unloadable for every later command.
    for (const p of [input.path, input.ontology]) {
      const file = p === undefined ? undefined : join(dirname(path), p);
      if (file && !(await ctx.host.exists(file))) throw new HostError(file, { code: 'ENOENT' });
    }
    const op = defined({ op: 'addModel', id: input.id, path: input.path, ontology: input.ontology });
    // The first `registry add` creates the registry (there is no `registry init`).
    if (!(await ctx.host.exists(path))) {
      const r = applyText('registry', JSON.stringify(EMPTY_REGISTRY), [op]);
      if (!r.ok) return fail(r.errors.map(inFile(rel(ctx.host, path))));
      await ctx.host.writeTextAtomic(path, r.text);
      const data = { applied: r.applied, inverse: r.inverse, changed: true, dryRun: false, registry: rel(ctx.host, path) };
      return finish(data, [], [rel(ctx.host, path)]);
    }
    const r = await applyOpsToFile(ctx, path, [op], false);
    return r.data ? { ...r, data: { ...r.data, registry: rel(ctx.host, path) } } : { ...r, data: undefined };
  },
  renderHuman: (r) => (r.data ? `Registered model in ${r.data.registry}.` : ''),
};

export const registryLink: CommandSpec<RegistryLinkInput, ApplyData & { id: string; registry: string }> = {
  name: 'registry link',
  inputSchema: def('registryLink'),
  validateInput: validateRegistryLinkInput,
  async run(input, ctx) {
    const path = await existingRegistry(ctx, input.registry);
    const loaded = await loadRegistry(ctx.host, path);
    if (!loaded.ok) return fail(loaded.errors);
    const physicalization = input.owner && input.pattern ? { owner: input.owner, pattern: input.pattern } : undefined;
    const { id, from, to, relationship, cardinality } = input;
    const op = defined({ op: 'addLink', id, from, to, relationship, cardinality, physicalization });
    const r = await applyOpsToFile(ctx, path, [op], false, loaded.reg.view);
    const linkId = (r.data?.applied[0] as { id?: string } | undefined)?.id;
    return r.data && linkId ? { ...r, data: { ...r.data, id: linkId, registry: rel(ctx.host, path) } } : { ...r, data: undefined };
  },
  renderHuman: (r) => (r.data ? `Added link ${r.data.id} to ${r.data.registry}.` : ''),
};

async function existingRegistry(ctx: CommandContext, opt: string | undefined): Promise<string> {
  const path = await findRegistry(ctx, opt);
  if (!path) throw new HostError(abs(ctx.host, 'registry.json'), 'no registry.json found here or in any parent directory');
  return path;
}

export const registryList: CommandSpec<RegistryListInput, { registry: string } & Pick<RegistryDoc, 'models' | 'links'>> = {
  name: 'registry list',
  inputSchema: def('registryList'),
  validateInput: validateRegistryListInput,
  async run(input, ctx) {
    const path = await existingRegistry(ctx, input.registry);
    const loaded = await loadRegistry(ctx.host, path);
    if (!loaded.ok) return fail(loaded.errors);
    return finish({ registry: rel(ctx.host, path), models: loaded.reg.doc.models, links: loaded.reg.doc.links }, []);
  },
  renderHuman(r) {
    if (!r.data) return '';
    return [
      ...r.data.models.map((m) => `model ${m.id}  ${m.path}`),
      ...r.data.links.map(
        (l) => `link  ${l.id}  ${l.from} -[${l.relationship} ${l.cardinality}]-> ${l.to}${l.physicalization ? `  (${l.physicalization.pattern}, owner ${l.physicalization.owner})` : ''}`,
      ),
    ].join('\n');
  },
};

// ── schema ───────────────────────────────────────────────────────────────────

export const schema: CommandSpec<SchemaInput, { name: string; schema: Record<string, unknown> }> = {
  name: 'schema',
  inputSchema: def('schema'),
  validateInput: validateSchemaInput,
  run: async (input) => finish({ name: input.name, schema: schemas[input.name] }, []),
  renderHuman: (r) => (r.data ? toJson(r.data.schema).trimEnd() : ''),
};

export const commands = { init, validate, show, apply, add, registryAdd, registryLink, registryList, schema };
