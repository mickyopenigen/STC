import { dirname, join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  CODES,
  applyModelText,
  applyOps,
  applyText,
  batchRenames,
  checkCanonical,
  diff as diffDocs,
  findTargets,
  identifyingBlocked,
  keepIdentifying,
  kindEffect,
  load,
  mergeText,
  modelKind,
  namePins,
  ontologyBaseKind,
  parseJson,
  parseNameMap,
  physicalizeText,
  pinsOf,
  previewRename,
  registryKind,
  renameEffect,
  renameMany,
  renameOps,
  schemaDiagnostics,
  setFieldsOp,
  setIdentifying,
  slugify,
  unpinNames,
  validateText,
  type Change,
  type Diagnostic,
  type CodeInfo,
  type DocumentKind,
  type EditTarget,
  type ErrorCode,
  type KindEffect,
  type NamePin,
  type PhysicalRename,
  type RegistryView,
  type RowError,
  type UnpinResult,
} from '@stc/core';
import { fkMappings, type FkMapping } from '@stc/core/query';
import {
  schemas,
  validateAddInput,
  validateCompileInput,
  validateApplyInput,
  validateDiffInput,
  validateExplainInput,
  validateImportDdlInput,
  validateImportUnityCatalogInput,
  validateInitInput,
  validateMergeInput,
  validatePhysicalizeInput,
  validateRegistryAddInput,
  validateRegistryLinkInput,
  validateRegistryListInput,
  validateRenameInput,
  validateSchemaInput,
  validateSetInput,
  validateShowInput,
  validateUnpinInput,
  validateValidateInput,
  type AddInput,
  type ApplyInput,
  type CompileInput,
  type DiffInput,
  type ExplainInput,
  type ImportDdlInput,
  type ImportUnityCatalogInput,
  type InitInput,
  type MergeInput,
  type ModelDoc,
  type ModelObject,
  type ModelOp,
  type PhysicalizeInput,
  type RegistryAddInput,
  type RegistryDoc,
  type RegistryLinkInput,
  type RegistryListInput,
  type RenameInput,
  type SchemaInput,
  type SetInput,
  type ShowInput,
  type UnpinInput,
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
import { irFromUnityCatalog, parseDatabricksDdl, planImport, renderDiffHtml, renderDiffMarkdown, reportImport, unityCatalogQueries, type ImportIR, type ImportReportItem, type UcRows } from '@stc/generators';
import { databricksAuth, runStatement, UcError } from './unity-catalog.js';
import { HostError, STDIN, type Host } from './host.js';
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
      formatVersion: '1.13',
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
    const attrs = await addGitattributes(host, dirname(file));
    return finish({ file: rel(host, file), modelId: id }, [], [rel(host, file), ...(attrs ? [rel(host, attrs)] : [])]);
  },
  renderHuman: (r) => (r.data ? `Created ${r.data.file} (model ${r.data.modelId}).` : ''),
};

const GITATTRIBUTES = ['*.model.json merge=stc', '*.ontology.json merge=stc'];

/** Appends the merge-driver lines missing from .gitattributes at the repo root (else `dir`); returns the path if written. */
async function addGitattributes(host: Host, dir: string): Promise<string | undefined> {
  const git = await host.findUp('.git', dir);
  const file = join(git ? dirname(git) : dir, '.gitattributes');
  const text = (await host.exists(file)) ? await host.readText(file) : '';
  const lines = text.split(/\r?\n/);
  const missing = GITATTRIBUTES.filter((l) => !lines.includes(l));
  if (!missing.length) return undefined;
  await host.writeTextAtomic(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
  return file;
}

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
  const r = load(text, ontologyBaseKind);
  return r.ok ? checkCanonical(text, r.doc, ontologyBaseKind) : r.errors;
}

// ── show ─────────────────────────────────────────────────────────────────────

/** The logical model view (`--logical`): the model without the generated `physical` and the `diagrams` layout. */
type LogicalModel = Omit<ModelDoc, 'physical' | 'diagrams'>;
type ShowData = { model: ModelDoc | LogicalModel } | { object: ModelObject };

/** One attribute's plain-language markers: key, required, its value list, the relationship it is the FK of. */
const attributeMarkers = (a: ModelObject['attributes'][number], vvlName: (ref: string) => string): string[] =>
  [
    a.keyRole === 'primary' ? 'key' : a.keyRole === 'alternate' ? 'alternate key' : '',
    a.nullable === false ? 'required' : '',
    a.vvlRef ? `values ${vvlName(a.vvlRef)}` : '',
    a.fkOf ? `foreign key of ${a.fkOf.relationship}` : '',
  ].filter(Boolean);

export const show: CommandSpec<ShowInput, ShowData> = {
  name: 'show',
  inputSchema: def('show'),
  validateInput: validateShowInput,
  async run(input, { host }) {
    const file = abs(host, input.file);
    const r = load(await host.readText(file), modelKind);
    if (!r.ok) return fail(r.errors.map(inFile(rel(host, file))));
    if (input.object === undefined) {
      return finish({ model: input.logical ? { ...r.doc, physical: undefined, diagrams: undefined } : r.doc }, []);
    }
    // --logical is a no-op here: an object has no physical or diagram part.
    const object = r.doc.objects.find((o) => o.id === input.object);
    return object ? finish({ object }, []) : usage(`${rel(host, file)} has no object ${input.object}.`);
  },
  renderHuman(r) {
    if (!r.data) return '';
    const doc = 'model' in r.data ? r.data.model : undefined;
    const objects = 'model' in r.data ? r.data.model.objects : [r.data.object];
    const vvlName = (ref: string) => doc?.vvls.find((v) => v.id === ref)?.name ?? ref;
    const objName = (id: string) => doc?.objects.find((o) => o.id === id)?.name ?? id;
    const head = doc
      ? [
          `${doc.model.name} (${doc.model.id})`,
          ...doc.imports.map((i) => `imports from ${i.model}: ${i.vvls.join(', ')}`),
          ...doc.vvls.map((v) => `${v.id}  ${v.name}: ${v.values.map((x) => x.code).join(', ')}`),
        ]
      : [];
    const lines = objects.flatMap((o) => [
      [`${o.id}  ${o.name}  [${o.layers.join(', ')}]`, o.supertype ? `kind of ${objName(o.supertype)}` : '', o.physicalization?.history ? `history ${o.physicalization.history}` : '']
        .filter(Boolean)
        .join('  '),
      ...o.attributes.map((a) => [`  ${a.id}  ${a.name}: ${a.logicalType}`, ...attributeMarkers(a, vvlName)].join('  ')),
    ]);
    const links = doc && fkMappings({ ...doc, physical: [], diagrams: [] });
    const rels = doc ? doc.relationships.map((x) => `${x.id}  ${x.from} -[${x.name} ${x.cardinality}]-> ${x.to}${keyMarker(links?.get(x.id)?.identifying, objName(x.to))}`) : [];
    return [...head, ...lines, ...rels].join('\n');
  },
};

/** What the outline adds to a relationship whose foreign key is in the child's key (D75), worked out rather than stored. */
const keyMarker = (state: FkMapping['identifying'] | undefined, name: string): string =>
  !state || state === 'no' ? '' : `  ${state === 'yes' ? 'part' : 'partly part'} of ${name}'s key`;

// ── apply / add ──────────────────────────────────────────────────────────────

interface ApplyData {
  applied: unknown[];
  inverse: unknown[];
  changed: boolean;
  dryRun: boolean;
  /** Model files only: whether the physical section was regenerated in the same write (D73). */
  physicalized?: boolean;
  /** When physicalized: semantic diff of the physical section, before -> after. */
  physicalChanges?: Change[];
}

/** The registry a model edit is checked against: registry.json found by walking up, if any (ARCHITECTURE §8). */
async function discoveredView({ host }: CommandContext, file: string): Promise<RegistryView | undefined> {
  const found = await host.findUp('registry.json', dirname(file));
  if (!found || found === file) return undefined;
  const r = await loadRegistry(host, found);
  // A registry that does not load is reported by `stc validate`; edits then run unchecked (REF_CROSS_UNCHECKED).
  return r.ok ? r.reg.view : undefined;
}

/** Applies `ops` to a model or registry file in one atomic write; a model edit re-physicalizes unless `physicalize` is false (D73); with 'required' it is refused when that fails (D76). */
async function applyOpsToFile(
  ctx: CommandContext,
  file: string,
  ops: unknown,
  dryRun: boolean,
  registry?: RegistryView,
  physicalize: boolean | 'required' = true,
): Promise<CommandResult<ApplyData>> {
  const kind = kindOf(file);
  if (kind === 'ontology') return usage('Ops cannot edit ontology files yet.');
  const f = rel(ctx.host, file);
  const text = await ctx.host.readText(file);
  const opCtx = { registry: registry ?? (kind === 'model' ? await discoveredView(ctx, file) : undefined) };
  const r = kind === 'model' && physicalize ? applyModelText(text, ops, opCtx, physicalize === 'required' && physicalize) : { ...applyText(kind, text, ops, opCtx), physicalized: false, warnings: [] };
  if (!r.ok) return fail(r.errors.map(inFile(f)));
  const data: ApplyData = { applied: r.applied, inverse: r.inverse, changed: r.changed, dryRun };
  if (kind === 'model') data.physicalized = r.physicalized;
  if (data.physicalized) {
    // Both texts loaded in applyModelText, so these loads cannot fail.
    const [a, b] = [text, r.text].map((t) => (load(t, modelKind) as { doc: ModelDoc }).doc);
    data.physicalChanges = diffDocs(a!, b!, modelKind).filter((c) => c.section === 'physical');
  }
  const write = r.changed && !dryRun;
  if (write) await ctx.host.writeTextAtomic(file, r.text);
  return finish(data, r.warnings.map(inFile(f)), write ? [f] : []);
}

const renderApplied = (r: CommandResult<ApplyData>): string =>
  r.data ? `${r.data.dryRun ? 'Dry run: ' : ''}${r.data.applied.length} op(s) applied${r.data.changed ? '' : ' (no change)'}.` : '';

export const apply: CommandSpec<ApplyInput, ApplyData> = {
  name: 'apply',
  inputSchema: def('apply'),
  validateInput: validateApplyInput,
  async run(input, ctx) {
    const { host } = ctx;
    let ops: unknown = input.ops;
    if (typeof input.ops === 'string') {
      const stdin = input.ops === '-';
      if (stdin && !host.readStdin) return usage('stdin is not available here; pass the op batch inline as an array.');
      const source = stdin ? STDIN : abs(host, input.ops);
      const parsed = parseJson(stdin ? await host.readStdin!() : await host.readText(source));
      if (!parsed.ok) return fail(parsed.errors.map(inFile(stdin ? STDIN : rel(host, source))));
      ops = parsed.value;
    }
    return applyOpsToFile(ctx, abs(host, input.file), ops, input.dryRun ?? false, undefined, input.physicalize ?? true);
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

/** `ops`, then the ones that put relationship `target`'s foreign key in the child's key or take it out (D75), as one batch. */
function withIdentifying(doc: ModelDoc, ops: ModelOp[], target: string | undefined, on: boolean): { ops: ModelOp[] } | { bad: CommandResult<never> } {
  const r = applyOps(doc, ops, modelKind);
  if (!r.ok) return { ops }; // applyOpsToFile reports it
  const id = target ?? (r.applied[0] as { id: string }).id;
  const why = on ? identifyingBlocked(r.doc, id) : undefined;
  return why === undefined ? { ops: [...ops, ...setIdentifying(r.doc, id, on)] } : { bad: usage(`identifying: ${why}`) };
}

export const add: CommandSpec<AddInput, ApplyData & { id: string }> = {
  name: 'add',
  inputSchema: def('add'),
  validateInput: validateAddInput,
  async run(input, ctx) {
    const file = abs(ctx.host, input.file);
    let ops = [addOp(input)];
    if (input.kind === 'rel' && input.identifying && kindOf(file) === 'model') {
      const m = load(await ctx.host.readText(file), modelKind);
      const more = m.ok ? withIdentifying(m.doc, ops as ModelOp[], undefined, true) : { ops };
      if ('bad' in more) return more.bad;
      ops = more.ops;
    }
    const r = await applyOpsToFile(ctx, file, ops, false);
    const id = (r.data?.applied[0] as { id?: string } | undefined)?.id;
    return r.data && id ? { ...r, data: { ...r.data, id } } : { ...r, data: undefined };
  },
  renderHuman: (r) => (r.data ? `Added ${r.data.id}.` : ''),
};

// ── rename ───────────────────────────────────────────────────────────────────

type EditData = ApplyData & { id: string };

async function loadModel({ host }: CommandContext, file: string): Promise<{ doc: ModelDoc } | { bad: CommandResult<never> }> {
  const f = rel(host, file);
  if (kindOf(file) !== 'model') return { bad: usage(`${f} is not a model file.`) };
  const r = load(await host.readText(file), modelKind);
  return r.ok ? { doc: r.doc } : { bad: fail(r.errors.map(inFile(f))) };
}

/** The one element `name` names; no match or several is a usage error. */
function oneTarget(doc: ModelDoc, name: string, f: string): { target: EditTarget } | { bad: CommandResult<never> } {
  const found = findTargets(doc, name);
  if (found.length === 1) return { target: found[0]! };
  if (!found.length) return { bad: usage(`${f} has no object, attribute, relationship or code list named ${name}; stc show lists them.`) };
  return { bad: usage(`${name} is ambiguous in ${f}. Use one of these IDs: ${found.map((t) => `${t.id} (${t.kind} ${t.label})`).join(', ')}.`) };
}

/** The model and the one element `target` names. */
async function findTarget(ctx: CommandContext, input: { file: string; target: string }): Promise<{ doc: ModelDoc; target: EditTarget } | { bad: CommandResult<never> }> {
  const file = abs(ctx.host, input.file);
  const m = await loadModel(ctx, file);
  if ('bad' in m) return m;
  const hit = oneTarget(m.doc, input.target, rel(ctx.host, file));
  return 'bad' in hit ? hit : { doc: m.doc, target: hit.target };
}

interface PhysicalNames {
  /** Names that stay because they are pinned, or are pinned now by keepPhysical. */
  pinned: { kind: string; name: string }[];
  /** Tables and columns whose name changes with this rename, the element's own first. */
  renamed: PhysicalRename[];
}
type RenameManyData = ApplyData & PhysicalNames & {
  /** What the rows of the mapping file renamed; an attribute that no row names has the line of the key it follows. */
  names: { id: string; kind: string; from: string; to: string; line: number }[];
};
type RenameData = (EditData & PhysicalNames) | RenameManyData;

const arrow = (r: PhysicalRename): string => `${r.from} → ${r.to}${r.kind === 'column' ? ` in ${r.table}` : ''}`;

/** Tables and columns that get another name, a line per table. */
function renamedLines(renamed: readonly PhysicalRename[]): string[] {
  const tables = new Map<string, { to?: string; columns: string[] }>();
  for (const r of renamed) {
    const t = tables.get(r.table) ?? { columns: [] };
    tables.set(r.table, t);
    if (r.kind === 'table') t.to = r.to;
    else t.columns.push(`${r.from} → ${r.to}`);
  }
  return [...tables].map(([from, { to, columns }]) => `  ${from}${to === undefined ? '' : ` → ${to}`}${columns.length ? ` (${columns.join(', ')})` : ''}`);
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** "2 tables and 5 columns", for a report. */
const countOf = (renamed: readonly PhysicalRename[]): string => {
  const tables = renamed.filter((r) => r.kind === 'table').length;
  return [tables && plural(tables, 'table'), renamed.length - tables && plural(renamed.length - tables, 'column')].filter(Boolean).join(' and ');
};
const DEPLOYED = 'If these tables are deployed, an alter script renames them there: stc compile ddl-databricks --mode alter.';

/** `stc rename --map`: every row of the file as one batch. */
async function renameFromMap(input: RenameInput & { map: string }, ctx: CommandContext): Promise<CommandResult<RenameManyData>> {
  const { host } = ctx;
  const { physical = false, dryRun = false } = input;
  const file = abs(host, input.file);
  const m = await loadModel(ctx, file);
  if ('bad' in m) return m.bad;
  const mapFile = rel(host, abs(host, input.map));
  const wrong = (errors: readonly RowError[]): CommandResult<never> => ({
    ...usage(''),
    diagnostics: errors.map((e) => ({ code: 'CLI_USAGE', severity: 'error', path: '', objectId: null, message: `line ${e.line}: ${e.message}`, file: mapFile })),
  });
  const { rows, errors } = parseNameMap(await host.readText(abs(host, input.map)));
  if (errors.length) return wrong(errors);
  const view = await discoveredView(ctx, file);
  const plan = renameMany(m.doc, rows, physical, { registry: view });
  if (!plan.ok) return wrong(plan.errors);
  const { ops, names, pinned } = plan;
  const renamed = batchRenames(m.doc, ops, { registry: view });
  const r = await applyOpsToFile(ctx, file, ops, dryRun, view, 'required');
  if (!r.data) {
    const from = (d: CliDiagnostic): string => {
      const at = plan.linesOf(d as Diagnostic);
      return at.length ? ` (line${at.length > 1 ? 's' : ''} ${at.join(' and ')} of ${mapFile})` : '';
    };
    return { ...r, data: undefined, diagnostics: r.diagnostics.map((d) => ({ ...d, message: d.message + from(d) })) };
  }
  const follows = names.filter((n) => n.follows);
  const report = [`${dryRun ? 'Dry run: ' : ''}Renamed ${plural(names.length - follows.length, 'name')} from ${mapFile}.`];
  if (follows.length) report.push(`Also renamed, with the key they point to: ${follows.map((n) => `${n.target.label} → ${n.name}`).join(', ')}.`);
  if (renamed.length) report.push(`${countOf(renamed)} renamed too:`, ...renamedLines(renamed), DEPLOYED);
  if (pinned.length) report.push(`${plural(pinned.length, 'table or column name')} ${pinned.length === 1 ? 'is' : 'are'} pinned and ${pinned.length === 1 ? 'stays' : 'stay'} as before. ${dryRun ? 'Add --physical to rename them too.' : `To let them follow, run stc unpin ${JSON.stringify(input.file)}.`}`);
  return {
    ...r,
    data: {
      ...r.data,
      names: names.map((n) => ({ id: n.target.id, kind: n.target.kind, from: n.target.label, to: n.name, line: n.line })),
      pinned: pinned.map((p) => ({ kind: p.kind, name: p.name })),
      renamed,
    },
    report,
  };
}

export const rename: CommandSpec<RenameInput, RenameData> = {
  name: 'rename',
  inputSchema: def('rename'),
  validateInput: validateRenameInput,
  async run(input, ctx) {
    const { target: ref, name, map, physical = false, keepPhysical = false, dryRun = false } = input;
    if (physical && keepPhysical) return usage('Use --physical or --keep-physical, not both.');
    if (map !== undefined) {
      if (ref !== undefined) return usage('Give one element and its new name, or --map with a file of names, not both.');
      if (keepPhysical) return usage('--map does not take --keep-physical. Rename those elements one at a time with --keep-physical first.');
      return renameFromMap({ ...input, map }, ctx);
    }
    if (ref === undefined || name === undefined) return usage('Give the element to rename and its new name, or --map with a file of old and new names.');
    const hit = await findTarget(ctx, { file: input.file, target: ref });
    if ('bad' in hit) return hit.bad;
    const { doc, target } = hit;
    const file = abs(ctx.host, input.file);
    const view = await discoveredView(ctx, file);
    const { ops, pinned } = renameOps(doc, target, name, physical);
    const effect = renameEffect(doc, ops[0] as Parameters<typeof renameEffect>[1], view);
    if (keepPhysical) ops.push(...effect.keep);
    const renamed = previewRename(doc, ops, view);
    const r = await applyOpsToFile(ctx, file, ops, dryRun, view, physical ? 'required' : true);
    if (!r.data) return { ...r, data: undefined };
    const kept = effect.renames.filter((k) => !renamed.some((x) => x.id === k.id));
    const again = dryRun ? 'Add --physical' : `Run stc rename ${JSON.stringify(input.file)} ${target.id} ${JSON.stringify(name)} --physical`;
    const [first, ...others] = renamed;
    const report = [`${dryRun ? 'Dry run: ' : ''}Renamed ${target.label} to ${name}.`];
    if (!physical) report.push(...pinned.map((p) => `The ${p.kind} keeps its pinned name ${p.name}.${keepPhysical ? '' : ` ${again} to rename the ${p.kind} too.`}`));
    if (!physical && !keepPhysical && pinned.length) report.push(`To let every pinned name follow, run stc unpin ${JSON.stringify(input.file)}.`);
    if (kept.length && keepPhysical) report.push(`These names stay as they are: ${kept.map((k) => (k.kind === 'table' ? k.from : `${k.from} in ${k.table}`)).join(', ')}.`);
    if (first) {
      report.push(`The ${first.kind} ${r.data.physicalized ? 'is renamed too' : 'will be renamed too when the tables are generated again'}: ${arrow(first)}.`);
      if (others.length) report.push(`Also renamed: ${others.map((o) => `${o.kind} ${arrow(o)}`).join(', ')}.`);
      if (!physical && !keepPhysical) report.push(dryRun ? `Add --keep-physical to keep the old name${others.length ? 's' : ''}.` : `To keep the old name${others.length ? 's' : ''}, rename it back and run this again with --keep-physical.`);
    }
    return {
      ...r,
      data: { ...r.data, id: target.id, pinned: physical ? [] : [...pinned.map((p) => ({ kind: p.kind, name: p.name })), ...(keepPhysical ? kept.map((k) => ({ kind: k.kind, name: k.from })) : [])], renamed },
      report,
    };
  },
  renderHuman: (r) => (r.report ?? []).join('\n'),
};

// ── unpin ────────────────────────────────────────────────────────────────────

interface Unpinned {
  /** Tables and columns that get the name generated from the model. */
  renamed: PhysicalRename[];
  /** Pinned names that stay, because the model is not valid without them. */
  kept: { kind: NamePin['kind']; name: string; reason: string }[];
}

const keptNames = ({ kept }: UnpinResult): Unpinned['kept'] => kept.map(({ pin, errors }) => ({ kind: pin.kind, name: pin.name, reason: errors[0]!.message }));
const unpinnedLines = ({ renamed, kept }: Unpinned): string[] => [
  ...(renamed.length ? [`${countOf(renamed)} now follow the names in the model:`, ...renamedLines(renamed)] : []),
  ...(kept.length ? [`${plural(kept.length, 'old name')} kept:`, ...kept.map((k) => `  ${k.name}: ${k.reason}`)] : []),
];

export const unpin: CommandSpec<UnpinInput, ApplyData & Unpinned> = {
  name: 'unpin',
  inputSchema: def('unpin'),
  validateInput: validateUnpinInput,
  async run(input, ctx) {
    const { names = [], dryRun = false } = input;
    const file = abs(ctx.host, input.file);
    const m = await loadModel(ctx, file);
    if ('bad' in m) return m.bad;
    const ids: string[] = [];
    for (const name of names) {
      const hit = oneTarget(m.doc, name, rel(ctx.host, file));
      if ('bad' in hit) return hit.bad;
      ids.push(hit.target.id);
    }
    const view = await discoveredView(ctx, file);
    const result = unpinNames(m.doc, names.length ? pinsOf(m.doc, ids) : undefined, { registry: view });
    const kept = keptNames(result);
    if (!result.ops.length) {
      const none = { applied: [], inverse: [], changed: false, dryRun, physicalized: false, renamed: [], kept };
      return { ...finish(none, []), report: kept.length ? unpinnedLines(none) : ['No table or column name is pinned here; they all follow the names in the model.'] };
    }
    const renamed = batchRenames(m.doc, result.ops, { registry: view });
    const r = await applyOpsToFile(ctx, file, result.ops, dryRun, view, 'required');
    if (!r.data) return { ...r, data: undefined };
    const [first, ...rest] = unpinnedLines({ renamed, kept });
    return { ...r, data: { ...r.data, renamed, kept }, report: [`${dryRun ? 'Dry run: ' : ''}${first ?? `${plural(result.unpinned.length, 'pinned name')} removed; no table or column changes its name.`}`, ...rest, ...(renamed.length ? [DEPLOYED] : [])] };
  },
  renderHuman: (r) => (r.report ?? []).join('\n'),
};

// ── set ──────────────────────────────────────────────────────────────────────

export const set: CommandSpec<SetInput, EditData> = {
  name: 'set',
  inputSchema: def('set'),
  validateInput: validateSetInput,
  async run(input, ctx) {
    const hit = await findTarget(ctx, input);
    if ('bad' in hit) return hit.bad;
    const { identifying, ...others } = input.fields;
    const gesture = hit.target.kind === 'relationship' && identifying !== undefined;
    if (gesture && !/^(true|false)$/.test(identifying.trim())) return usage(`identifying=${identifying}: Use true or false.`);
    let ops: ModelOp[] = [];
    let kinds: KindEffect | undefined;
    if (!gesture || Object.keys(others).length) {
      const built = setFieldsOp(hit.target, gesture ? others : input.fields);
      if (!built.ok) return { ...usage(''), diagnostics: built.errors.flatMap((message) => usage(message).diagnostics) };
      const supertype = built.op.op === 'updateObject' ? built.op.set?.supertype : undefined;
      kinds = supertype ? kindEffect(hit.doc, hit.target.id, supertype) : undefined;
      ops = [built.op, ...(kinds?.ops ?? [])];
      // A kind of an object that keeps history stays in its children's keys, as in the canvas (#296).
      if (supertype && applyOps(hit.doc, ops, modelKind).ok) ops.push(...keepIdentifying(hit.doc, ops));
    }
    if (gesture) {
      const all = withIdentifying(hit.doc, ops, hit.target.id, identifying.trim() === 'true');
      if ('bad' in all) return all.bad;
      ops = all.ops;
    }
    const dryRun = input.dryRun ?? false;
    const r = await applyOpsToFile(ctx, abs(ctx.host, input.file), ops, dryRun);
    if (!r.data) return { ...r, data: undefined };
    const done = `Updated ${Object.keys(input.fields).join(', ')} on ${hit.target.label}${r.data.changed ? '' : ' (no change)'}.`;
    const report = [`${dryRun ? 'Dry run: ' : ''}${done}`];
    if (kinds?.root) report.push(`${kinds.root.name} ${dryRun ? 'would store' : 'now stores'} its kinds as ${kinds.pattern === 'subtype.rollup' ? 'one table for all kinds' : 'a table per kind'}.`);
    return { ...r, data: { ...r.data, id: hit.target.id }, report };
  },
  renderHuman: (r) => (r.report ?? []).join('\n'),
};

// ── registry ─────────────────────────────────────────────────────────────────

/** --registry, else registry.json found by walking up from the cwd. */
async function findRegistry({ host }: CommandContext, opt: string | undefined): Promise<string | undefined> {
  return opt === undefined ? host.findUp('registry.json', host.cwd()) : abs(host, opt);
}

const EMPTY_REGISTRY: RegistryDoc = {
  $schema: 'https://schemas.stc.invalid/registry.schema.v1.json',
  formatVersion: '1.2',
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
        (l) => `link  ${l.id}  ${l.from} -[${l.relationship} ${l.cardinality}]-> ${l.to}${l.physicalization ? `  (${l.physicalization.pattern ?? 'default'}, owner ${l.physicalization.owner})` : ''}`,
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

export const diff: CommandSpec<DiffInput, { changes: Change[]; text?: string }> = {
  name: 'diff',
  inputSchema: def('diff'),
  validateInput: validateDiffInput,
  async run(input, { host }) {
    if (input.b !== undefined && input.from !== undefined) return usage('stc diff takes two files, or one file and --from <ref>, not both.');
    // One file: the working-tree file against Git revision `from` (default HEAD).
    const ref = input.b === undefined ? (input.from ?? 'HEAD') : undefined;
    const b = abs(host, input.b ?? input.a);
    const a = abs(host, input.a);
    const kind = kindOf(b);
    if (kind === 'ontology' || kindOf(a) !== kind) return usage('stc diff compares two model files or two registry files.');
    const docKind = (kind === 'model' ? modelKind : registryKind) as DocumentKind<unknown, never>;
    const aLabel = ref === undefined ? rel(host, a) : `${ref}:${rel(host, b)}`;
    const aText = ref === undefined ? await host.readText(a) : await gitBase(host, ref, b);
    const [la, lb] = [load(aText, docKind), load(await host.readText(b), docKind)];
    if (!la.ok || !lb.ok) return fail([...(la.ok ? [] : la.errors.map(inFile(aLabel))), ...(lb.ok ? [] : lb.errors.map(inFile(rel(host, b))))]);
    const changes = diffDocs(la.doc, lb.doc, docKind, { includeLayout: input.includeLayout ?? false });
    const format = input.format ?? 'json';
    if (format === 'json') return finish({ changes }, []);
    const files = [{ label: rel(host, b), ...(ref === undefined ? {} : { base: ref }), before: la.doc, after: lb.doc, changes }];
    return finish({ changes, text: format === 'markdown' ? renderDiffMarkdown(files) : renderDiffHtml(files) }, []);
  },
  renderHuman: (r) =>
    r.data?.text !== undefined
      ? r.data.text.replace(/\n$/, '')
      : r.data
      ? r.data.changes.map((c) => `${c.kind} ${c.entity} ${c.id}${c.fields ? ` (${c.fields.map((f) => f.path).join(', ')})` : ''}`).join('\n') || 'No changes.'
      : '',
};

/** The base of a one-file diff. A missing baseline gets a hint: commit one first, or compare two files. */
async function gitBase(host: Host, ref: string, file: string): Promise<string> {
  try {
    return await host.gitShow(ref, file);
  } catch (e) {
    if (e instanceof HostError && (e.gitFailure === 'notRepo' || e.gitFailure === 'notInRef' || e.gitFailure === 'unknownRef')) {
      e.hint = 'Commit the baseline first (git add, then git commit), or compare two files with stc diff <before> <after>.';
    }
    throw e;
  }
}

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
    const options: Record<string, unknown> = structuredClone(input.options ?? {});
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
    // `from` (alter base): a model file if one exists at that path, else a Git ref of this model file.
    if (typeof options.from === 'string') {
      const from = abs(host, options.from);
      const isFile = await host.exists(from);
      const base = load(isFile ? await host.readText(from) : await host.gitShow(options.from, file), modelKind);
      if (!base.ok) return fail(base.errors.map(inFile(isFile ? rel(host, from) : `${options.from}:${f}`)));
      options.from = base.doc;
    }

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

// ── import ddl ───────────────────────────────────────────────────────────────

interface ImportDdlData extends Partial<Unpinned> {
  file: string;
  modelId: string;
  ops: number;
  /** Source items the import could not carry. */
  unmapped: ImportReportItem[];
  /** How the regenerated DDL still differs from the source; empty means an exact round trip. */
  residuals: ImportReportItem[];
}

export const importDdl: CommandSpec<ImportDdlInput, ImportDdlData> = {
  name: 'import ddl',
  inputSchema: def('importDdl'),
  validateInput: validateImportDdlInput,
  run: (input, ctx) => importInto(input, ctx, async () => parseDatabricksDdl(await ctx.host.readText(abs(ctx.host, input.file)))),
  renderHuman: (r) =>
    r.data
      ? [`Imported into ${r.data.file} (model ${r.data.modelId}, ${r.data.ops} op(s)).`, ...(r.report ?? [])].join('\n')
      : '',
};

/** Shared by the import commands: plan, apply, physicalize, validate, verify, then one atomic write. */
async function importInto(
  input: { into?: string; out?: string; id?: string; unpin?: boolean },
  ctx: CommandContext,
  source: () => Promise<ImportIR | CommandResult<never>>,
): Promise<CommandResult<ImportDdlData>> {
  const { host } = ctx;
  if (input.into !== undefined && (input.out !== undefined || input.id !== undefined)) return usage('--into adds to an existing model; it takes no --out or --id.');
  const ir = await source();
  if ('exitCode' in ir) return ir;
  let file: string;
  let base: string;
  let existing: ModelDoc | undefined;
  let registry: RegistryView | undefined;
  if (input.into !== undefined) {
    file = abs(host, input.into);
    base = await host.readText(file);
    const loaded = load(base, modelKind);
    if (!loaded.ok) return fail(loaded.errors.map(inFile(rel(host, file))));
    existing = loaded.doc;
    registry = await discoveredView(ctx, file);
  }
  const plan = planImport(ir, existing, { modelId: input.id });
  if (input.into === undefined) {
    file = abs(host, input.out ?? `${plan.modelId}.model.json`);
    if (await host.exists(file)) return usage(`${rel(host, file)} already exists; refusing to overwrite it (use --into to add to it).`);
    const doc: ModelDoc = {
      $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
      formatVersion: '1.13',
      model: { id: plan.modelId, name: plan.modelId },
      settings: {},
      imports: [],
      vvls: [],
      objects: [],
      relationships: [],
      physical: [],
      diagrams: [],
    };
    base = JSON.stringify(doc);
  }
  const f = rel(host, file!);
  // ops -> validate -> apply, then the generated physical layer (D23), then full validation: nothing invalid is written.
  const applied = applyText('model', base!, plan.ops, { registry });
  if (!applied.ok) return fail(applied.errors.map(inFile(f)));
  const phys = physicalizeText(applied.text, { registry });
  if (!phys.ok) return fail(phys.errors.map(inFile(f)));
  const invalid = validateText('model', phys.text, { gate: 'validate', registry }).filter((d) => d.severity === 'error');
  if (invalid.length) return fail(invalid.map(inFile(f)));
  const doc = (load(phys.text, modelKind) as { doc: ModelDoc }).doc;
  const { residuals, lines } = reportImport(ir, plan.unmapped, doc, registry);
  const report = lines.length ? lines : ['Everything was carried over exactly.'];
  // Only the names this import pinned: the ones already in the model stay as they are.
  const old = new Set([...(existing?.objects ?? []), ...(existing?.relationships ?? [])].map((x) => x.id));
  const pins = namePins(doc).filter((p) => !old.has(p.target));
  let text = phys.text;
  let unpinned: Unpinned | undefined;
  if (input.unpin) {
    const result = unpinNames(doc, pins, { registry });
    unpinned = { renamed: batchRenames(doc, result.ops, { registry }), kept: keptNames(result) };
    if (result.ops.length) {
      const next = applyModelText(text, result.ops, { registry }, 'required');
      if (!next.ok) return fail(next.errors.map(inFile(f)));
      text = next.text;
    }
    report.push(...unpinnedLines(unpinned));
  } else if (pins.length) report.push(`${plural(pins.length, 'table and column name')} kept as in the source. To let them follow the names in the model, run stc unpin ${JSON.stringify(f)}, or import with --unpin.`);
  await host.writeTextAtomic(file!, text);
  return { ...finish({ file: f, modelId: plan.modelId, ops: plan.ops.length, unmapped: plan.unmapped, residuals, ...unpinned }, [], [f]), report };
}

// ── import unity-catalog ─────────────────────────────────────────────────────

export const importUnityCatalog: CommandSpec<ImportUnityCatalogInput, ImportDdlData> = {
  name: 'import unity-catalog',
  inputSchema: def('importUnityCatalog'),
  validateInput: validateImportUnityCatalogInput,
  run: (input, ctx) =>
    importInto(input, ctx, async () => {
      const auth = await databricksAuth(ctx.host);
      if (typeof auth === 'string') return usage(auth);
      const rows: Partial<UcRows> = {};
      try {
        for (const [k, sql] of Object.entries(unityCatalogQueries(input.catalog)))
          rows[k as keyof UcRows] = await runStatement(ctx.host, auth, input.warehouse, sql, [{ name: 'schema', value: input.schema }]);
      } catch (e) {
        if (!(e instanceof UcError)) throw e;
        return { ok: false, exitCode: 3, diagnostics: [{ code: 'CLI_IO', severity: 'error', path: '', objectId: null, message: e.message }], writes: [] };
      }
      if (!rows.tables!.length) return usage(`No tables in ${input.catalog}.${input.schema} (or no access to them).`);
      return irFromUnityCatalog(input.catalog, input.schema, rows as UcRows);
    }),
  renderHuman: importDdl.renderHuman,
};

// ── merge ────────────────────────────────────────────────────────────────────

interface MergeData {
  file: string;
  conflicts: number;
  /** The conflict report, when there are conflicts. */
  report?: string;
  /** Other registered models the merge leaves with a stale physical layer (D44); reported, not rewritten. */
  stale: string[];
}

export const merge: CommandSpec<MergeInput, MergeData> = {
  name: 'merge',
  inputSchema: def('merge'),
  validateInput: validateMergeInput,
  async run(input, { host }) {
    // %A is a temp file: the kind, the registry and the report all come from the real path (Risk 8).
    const path = abs(host, input.path);
    const kind = kindOf(path);
    if (kind === 'registry') return usage('stc merge merges model and ontology files.');
    const ours = abs(host, input.ours);
    const [base, oursText, theirs] = await Promise.all([input.base, input.ours, input.theirs].map((p) => host.readText(abs(host, p))));
    const regPath = kind === 'model' ? await host.findUp('registry.json', dirname(path)) : undefined;
    const reg = regPath ? await loadRegistry(host, regPath) : undefined;
    if (reg && !reg.ok) return fail(reg.errors);
    const r = mergeText(kind, base!, oursText!, theirs!, { layout: input.layout, registry: reg?.reg.view });
    const file = rel(host, path);
    if (!r.ok) return fail(r.errors.map(inFile(file)));
    const writes: string[] = [];
    if (r.text !== oursText) {
      await host.writeTextAtomic(ours, r.text);
      writes.push(rel(host, ours));
    }
    const report = r.conflicts.length ? `${path}.stc-conflicts.json` : undefined;
    if (report) {
      await host.writeTextAtomic(report, toJson({ file, conflicts: r.conflicts }));
      writes.push(rel(host, report));
    }
    const stale = r.stale.map((id) => rel(host, resolve(dirname(regPath!), reg!.reg.doc.models.find((m) => m.id === id)!.path)));
    const diagnostics: CliDiagnostic[] = [
      ...r.conflicts.map(({ code, severity, path, objectId, message, hint }) => ({ code, severity, path, objectId, message, ...(hint ? { hint } : {}), file })),
      ...stale.map((f): CliDiagnostic => ({
        code: 'PHYSICAL_DRIFT',
        severity: 'warning',
        path: '/physical',
        objectId: null,
        message: `The merge of ${file} leaves this physical layer stale.`,
        hint: 'Run stc physicalize --registry.',
        file: f,
      })),
    ];
    return finish(defined({ file, conflicts: r.conflicts.length, report: report && rel(host, report), stale }), diagnostics, writes);
  },
  renderHuman: (r) =>
    r.data ? (r.data.conflicts ? `${r.data.file}: ${r.data.conflicts} conflict(s); see ${r.data.report}.` : `${r.data.file}: merged.`) : '',
};

// ── schema ───────────────────────────────────────────────────────────────────

export const schema: CommandSpec<SchemaInput, { name: string; schema: Record<string, unknown> }> = {
  name: 'schema',
  inputSchema: def('schema'),
  validateInput: validateSchemaInput,
  run: async (input) => finish({ name: input.name, schema: schemas[input.name] }, []),
  renderHuman: (r) => (r.data ? toJson(r.data.schema).trimEnd() : ''),
};

// ── explain ──────────────────────────────────────────────────────────────────

type ExplainData = ({ code: ErrorCode } & CodeInfo) | { codes: { code: ErrorCode; severity: CodeInfo['severity']; description: string }[] };

export const explain: CommandSpec<ExplainInput, ExplainData> = {
  name: 'explain',
  inputSchema: def('explain'),
  validateInput: validateExplainInput,
  async run(input) {
    const all = Object.entries(CODES) as [ErrorCode, CodeInfo][];
    if (input.code === undefined) return finish({ codes: all.map(([code, c]) => ({ code, severity: c.severity, description: c.description })) }, []);
    const hit = all.find(([code]) => code === input.code);
    return hit ? finish({ code: hit[0], ...hit[1] }, []) : usage(`No code ${input.code}; run stc explain to list them.`);
  },
  renderHuman(r) {
    if (!r.data) return '';
    if ('codes' in r.data) return r.data.codes.map((c) => `${c.code} (${c.severity}): ${c.description}`).join('\n');
    const c = r.data;
    return [`${c.code} (${c.severity}; checked on ${c.gates.join(', ')})`, '', c.description, '', `fix: ${c.fix}`, '', c.explain].join('\n');
  },
};

export const commands = { init, validate, show, apply, add, rename, unpin, set, physicalize, registryAdd, registryLink, registryList, diff, compile, importDdl, importUnityCatalog, merge, schema, explain };
