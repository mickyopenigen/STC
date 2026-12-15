import { dirname, join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  applyText,
  checkCanonical,
  diff as diffDocs,
  load,
  modelKind,
  ontologyStubKind,
  parseJson,
  physicalizeText,
  registryKind,
  schemaDiagnostics,
  slugify,
  validateText,
  type Change,
  type DocumentKind,
  type RegistryView,
} from '@stc/core';
import {
  schemas,
  validateAddInput,
  validateCompileInput,
  validateApplyInput,
  validateDiffInput,
  validateInitInput,
  validatePhysicalizeInput,
  validateRegistryAddInput,
  validateRegistryLinkInput,
  validateRegistryListInput,
  validateSchemaInput,
  validateShowInput,
  validateValidateInput,
  type AddInput,
  type ApplyInput,
  type CompileInput,
  type DiffInput,
  type InitInput,
  type ModelDoc,
  type ModelObject,
  type PhysicalizeInput,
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
      formatVersion: '1.1',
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
  formatVersion: '1.1',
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

// ── physicalize ──────────────────────────────────────────────────────────────

interface PhysicalizedModel {
  file: string;
  changed: boolean;
  /** Semantic diff of the physical section, stored -> generated. */
  changes: Change[];
}

export const physicalize: CommandSpec<PhysicalizeInput, { check: boolean; models: PhysicalizedModel[] }> = {
  name: 'physicalize',
  inputSchema: def('physicalize'),
  validateInput: validatePhysicalizeInput,
  async run(input, ctx) {
    const { host } = ctx;
    const file = input.file === undefined ? undefined : abs(host, input.file);
    const regPath = await registryPath(host, input.registry, file ? dirname(file) : host.cwd());
    const texts = new Map<string, string>();
    let view: RegistryView | undefined;
    if (regPath) {
      const r = await loadRegistry(host, regPath);
      if (!r.ok) return fail(r.errors);
      view = r.reg.view;
      for (const m of r.reg.doc.models) {
        const p = resolve(dirname(regPath), m.path);
        texts.set(p, r.reg.files.get(p)!);
      }
    } else if (file) view = await discoveredView(ctx, file);
    const targets = file ? [file] : [...texts.keys()];
    const check = input.check ?? false;
    const models: PhysicalizedModel[] = [];
    const pending: [string, string][] = [];
    const diagnostics: CliDiagnostic[] = [];
    for (const path of targets) {
      const text = texts.get(path) ?? (await host.readText(path));
      const f = rel(host, path);
      const r = physicalizeText(text, { registry: view });
      if (!r.ok) {
        // A refusal fails the command even when core rates the code a warning elsewhere (REF_CROSS_UNCHECKED).
        diagnostics.push(...r.errors.map((d) => ({ ...inFile(f)(d), severity: 'error' as const })));
        continue;
      }
      // Both texts loaded in physicalizeText, so these loads cannot fail.
      const [a, b] = [text, r.text].map((t) => (load(t, modelKind) as { doc: ModelDoc }).doc);
      models.push({ file: f, changed: r.changed, changes: diffDocs(a!, b!, modelKind).filter((c) => c.section === 'physical') });
      if (check) {
        // Drift verdict is the validator's (an engineVersion-only difference is a warning, Q12).
        const drift = validateText('model', text, { gate: 'validate', registry: view }).filter((d) => d.code.startsWith('PHYSICAL_'));
        diagnostics.push(...drift.map(inFile(f)));
      } else if (r.changed) pending.push([path, r.text]);
    }
    // All or nothing: write only once every target physicalized cleanly.
    if (diagnostics.some((d) => d.severity === 'error')) return finish({ check, models }, diagnostics);
    for (const [path, text] of pending) await host.writeTextAtomic(path, text);
    return finish({ check, models }, diagnostics, pending.map(([p]) => rel(host, p)));
  },
  renderHuman: (r) =>
    (r.data?.models ?? [])
      .map((m) => `${m.file}: ${!m.changed ? 'up to date' : r.data!.check ? `${m.changes.length} physical change(s) pending` : 'regenerated'}`)
      .join('\n'),
};

// ── diff ─────────────────────────────────────────────────────────────────────

export const diff: CommandSpec<DiffInput, { changes: Change[] }> = {
  name: 'diff',
  inputSchema: def('diff'),
  validateInput: validateDiffInput,
  async run(input, { host }) {
    const [a, b] = [abs(host, input.a), abs(host, input.b)];
    const kind = kindOf(b);
    if (kind === 'ontology' || kindOf(a) !== kind) return usage('stc diff compares two model files or two registry files.');
    const docKind = (kind === 'model' ? modelKind : registryKind) as DocumentKind<unknown, never>;
    const [la, lb] = [load(await host.readText(a), docKind), load(await host.readText(b), docKind)];
    if (!la.ok || !lb.ok) return fail([...(la.ok ? [] : la.errors.map(inFile(rel(host, a)))), ...(lb.ok ? [] : lb.errors.map(inFile(rel(host, b))))]);
    return finish({ changes: diffDocs(la.doc, lb.doc, docKind, { includeLayout: input.includeLayout ?? false }) }, []);
  },
  renderHuman: (r) =>
    r.data
      ? r.data.changes.map((c) => `${c.kind} ${c.entity} ${c.id}${c.fields ? ` (${c.fields.map((f) => f.path).join(', ')})` : ''}`).join('\n') || 'No changes.'
      : '',
};

// ── compile ──────────────────────────────────────────────────────────────────

// Targets ship plain JSON Schemas; CLI option values arrive as strings, so coerce (and fill defaults).
const ajv = new Ajv2020({ allErrors: true, coerceTypes: true, useDefaults: true, strict: false });

/** A relative POSIX path that stays inside --out: no empty, `.` or `..` segments, no `\` or `:` (drive letters). */
const safeArtifactPath = (p: string): boolean => !/[\\:]/.test(p) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

interface CompileData {
  target: string;
  out: string;
  artifacts: { path: string; mediaType: string }[];
}

export const compile: CommandSpec<CompileInput, CompileData> = {
  name: 'compile',
  inputSchema: def('compile'),
  validateInput: validateCompileInput,
  async run(input, ctx) {
    const { host, targets } = ctx;
    const target = targets.get(input.target);
    if (!target) return usage(`Unknown compile target '${input.target}'. Known: ${targets.list().map((t) => t.id).join(', ') || '(none)'}.`);
    const options = structuredClone(input.options ?? {});
    const bad = schemaDiagnostics(ajv.compile(target.optionsSchema), options);
    if (bad.length) return { ...usage(''), diagnostics: bad.map((d) => ({ ...d, code: 'CLI_USAGE', message: `options${d.path}: ${d.message}` })) };

    const file = abs(host, input.file);
    const f = rel(host, file);
    const regPath = await registryPath(host, input.registry, dirname(file));
    let view: RegistryView | undefined;
    if (regPath) {
      const r = await loadRegistry(host, regPath);
      if (!r.ok) return fail(r.errors);
      view = r.reg.view;
    } else view = await discoveredView(ctx, file);
    const text = await host.readText(file);
    // Compile only a valid model (that includes a current physical layer).
    const invalid = validateText('model', text, { gate: 'validate', registry: view }).filter((d) => d.severity === 'error');
    if (invalid.length) return fail(invalid.map(inFile(f)));
    const model = (load(text, modelKind) as { doc: ModelDoc }).doc;

    const checked = (target.check?.(model, view, options) ?? []).map(inFile(f));
    if (checked.some((d) => d.severity === 'error')) return finish<CompileData>(undefined, checked);
    const artifacts = target.compile(model, view, options);
    const seen = new Set<string>();
    for (const a of artifacts) {
      if (!safeArtifactPath(a.path) || seen.has(a.path)) throw new Error(`Compile target '${target.id}' returned an unsafe or duplicate artifact path '${a.path}'.`);
      seen.add(a.path);
    }
    const out = abs(host, input.out ?? '.');
    const writes: string[] = [];
    for (const a of artifacts) {
      const path = join(out, a.path);
      await host.writeTextAtomic(path, a.content);
      writes.push(rel(host, path));
    }
    const data = { target: target.id, out: rel(host, out), artifacts: artifacts.map(({ path, mediaType }) => ({ path, mediaType })) };
    return finish(data, checked, writes);
  },
  renderHuman: (r) => (r.data ? `Compiled ${r.data.artifacts.length} artifact(s) with ${r.data.target} into ${r.data.out}.` : ''),
};

// ── schema ───────────────────────────────────────────────────────────────────

export const schema: CommandSpec<SchemaInput, { name: string; schema: Record<string, unknown> }> = {
  name: 'schema',
  inputSchema: def('schema'),
  validateInput: validateSchemaInput,
  run: async (input) => finish({ name: input.name, schema: schemas[input.name] }, []),
  renderHuman: (r) => (r.data ? toJson(r.data.schema).trimEnd() : ''),
};

export const commands = { init, validate, show, apply, add, physicalize, registryAdd, registryLink, registryList, diff, compile, schema };
