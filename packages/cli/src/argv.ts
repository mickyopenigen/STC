import { Command, CommanderError, Help } from 'commander';
import { builtinTargets, createTargetRegistry, type CompileTarget, type TargetRegistry } from '@stc/generators';
import { execute, usage, type CommandResult, type CommandSpec } from './command.js';
import { applyHelp } from './apply-help.js';
import * as c from './commands.js';
import { createNodeHost, type Host } from './host.js';
import { renderHuman, renderJson } from './render.js';

export interface CliOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const list = (v: string): string[] => v.split(',').filter(Boolean);
const int = (v: string): number => Number(v);
/** `field=value` -> [field, value]; the value may hold more `=`. */
const assignment = (tok: string): [string, string] => {
  const k = tok.indexOf('=');
  if (k < 1) throw new CommanderError(2, 'stc.usage', `error: expected field=value, got '${tok}'`);
  return [tok.slice(0, k), tok.slice(k + 1)];
};

interface OptionSchema {
  type?: unknown;
  enum?: unknown[];
  default?: unknown;
  description?: string;
}
const optionsOf = (target: CompileTarget | undefined): Record<string, OptionSchema> =>
  (target?.optionsSchema as { properties?: Record<string, OptionSchema> } | undefined)?.properties ?? {};

/** The options of each target, from its optionsSchema, as `stc compile --help` lists them; the inverse of compileInput's flags. */
function targetHelp(targets: readonly CompileTarget[]): string {
  const help = new Help();
  return targets
    .map((t) => {
      const items = Object.entries(optionsOf(t)).map(([key, p]) => {
        const flag = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
        const term = p.type === 'boolean' ? `--[no-]${flag}` : `--${flag} <${p.enum?.join('|') ?? 'value'}>`;
        return [term, [p.description, p.default !== undefined && `(default: ${String(p.default)})`].filter(Boolean).join(' ')] as const;
      });
      const width = Math.max(0, ...items.map(([term]) => term.length));
      return [`\nOptions of target ${t.id}:`, ...items.map(([term, text]) => help.formatItem(term, width, text, help))].join('\n');
    })
    .join('\n');
}

/**
 * `<file> --mode alter --allow-destructive` -> `{ file, options: { mode: 'alter', allowDestructive: true } }`.
 * Flags are camelCased; a flag whose optionsSchema property is boolean takes no value (`--no-<flag>` sets it false), any other takes the next token
 * (or `--flag=value`). Values stay strings; the compile command coerces them against the schema.
 */
function compileInput(targets: TargetRegistry, target: string, rest: string[], o: object): object {
  const props = optionsOf(targets.get(target));
  const options: Record<string, string | boolean> = {};
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i]!;
    const m = /^--([^=]+)(?:=(.*))?$/.exec(tok);
    if (!m) {
      files.push(tok);
      continue;
    }
    const key = m[1]!.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const off = /^no[A-Z]/.test(key) ? key[2]!.toLowerCase() + key.slice(3) : undefined;
    if (m[2] !== undefined) options[key] = m[2];
    else if (props[key]?.type === 'boolean') options[key] = true;
    else if (off !== undefined && props[off]?.type === 'boolean') options[off] = false;
    else if (i + 1 < rest.length) options[key] = rest[++i]!;
    else throw new CommanderError(2, 'stc.usage', `error: option '${tok}' needs a value`);
  }
  if (files.length !== 1) throw new CommanderError(2, 'stc.usage', `error: stc compile takes one model file, got ${files.length}`);
  return { target, file: files[0], ...o, ...(Object.keys(options).length ? { options } : {}) };
}

/** argv (without node and script) -> one command run -> rendered output. Never calls process.exit. */
export async function runCli(
  argv: readonly string[],
  host: Host = createNodeHost(),
  targets: TargetRegistry = createTargetRegistry(builtinTargets),
): Promise<CliOutput> {
  let stdout = '';
  let stderr = '';
  let out: { spec: CommandSpec<never, unknown>; result: CommandResult<unknown> } | undefined;
  const json = argv.includes('--json');

  const program = new Command('stc')
    .description('STC: the model is the source code for the data platform.')
    .exitOverride()
    .configureOutput({ writeOut: (s) => (stdout += s), writeErr: (s) => (stderr += s) })
    .showHelpAfterError(false);

  // Every leaf command takes --json; the action maps argv to the command's input object.
  const leaf = <I>(parent: Command, nameAndArgs: string, desc: string, spec: CommandSpec<I, unknown>, toInput: (...a: never[]) => unknown) =>
    parent
      .command(nameAndArgs)
      .description(desc)
      .option('--json', 'print the result envelope as canonical JSON')
      .action(async (...a: unknown[]) => {
        const cmd = a.pop() as Command;
        const opts = cmd.opts();
        delete opts.json; // an output mode, not part of the command input
        const input = (toInput as (...x: unknown[]) => unknown)(...a.slice(0, -1), opts);
        out = { spec: spec as CommandSpec<never, unknown>, result: await execute(spec, input, { host, targets }) };
      });

  leaf(program, 'init <name>', 'create <slug>.model.json', c.init, (name: string, o: object) => ({ name, ...o })).option(
    '--dir <dir>',
    'directory to create it in',
  );
  leaf(program, 'validate [file]', 'validate a model, registry or ontology file', c.validate, (file: string | undefined, o: object) =>
    file === undefined ? o : { file, ...o },
  )
    .option('--registry [path]', 'check cross-model refs against registry.json (walks up when no path is given)')
    .option('--strict', 'FMT_NOT_CANONICAL is an error');
  leaf(program, 'show <file>', 'print a model', c.show, (file: string, o: object) => ({ file, ...o }))
    .option('--logical', 'the logical model view: leave out the generated physical layer and the diagrams')
    .option('--object <id>', 'one object only');
  leaf(program, 'apply <file> <ops>', 'apply a JSON op batch (a file, or - for stdin), all or nothing; stc apply --help lists the ops', c.apply, (file: string, ops: string, o: object) => ({
    file,
    ops,
    ...o,
  }))
    .option('--dry-run', 'validate and apply in memory; write nothing')
    .option('--no-physicalize', 'leave the physical layer as it was (a model edit re-physicalizes by default)')
    .addHelpText('after', applyHelp);

  leaf(program, 'physicalize [file]', 'regenerate the physical layer of a model, or of every registry model', c.physicalize, (file: string | undefined, o: object) =>
    file === undefined ? o : { file, ...o },
  )
    .option('--registry [path]', 'resolve cross-model links via registry.json; with no file, every registered model (walks up when no path is given)')
    .option('--check', 'write nothing; exit 1 when the stored physical layer has drifted');
  // Human output defaults to the grouped report; --json (and MCP) keep the change list only unless --format asks.
  leaf(program, 'diff <a> [b]', 'semantic diff of two model (or registry) files by ID; with one file, against Git HEAD (or --from <ref>)', c.diff, (a: string, b: string | undefined, o: { format?: string }) => ({
    a,
    ...(b === undefined ? {} : { b }),
    ...o,
    ...(json || o.format !== undefined ? {} : { format: 'markdown' }),
  }))
    .option('--from <ref>', 'with one file: the Git revision to compare against (default HEAD)')
    .option('--format <format>', 'json (the change list), markdown or html (a grouped report; the default without --json)')
    .option('--include-layout', 'include diagram layout changes');

  leaf(program, 'merge <base> <ours> <theirs>', 'semantic 3-way merge of a model or ontology file (git: stc merge %O %A %B --path %P)', c.merge, (base: string, ours: string, theirs: string, o: object) => ({ base, ours, theirs, ...o }))
    .option('--path <path>', "the file's real path, git's %P (required)")
    .option('--layout <side>', 'ours (default) or theirs: which side wins layout conflicts');

  const add = program.command('add').description('add one element (sugar over apply)');
  leaf(add, 'entity <file> <name>', 'add an object', c.add, (file: string, name: string, o: object) => ({ kind: 'entity', file, name, ...o }))
    .option('--id <id>')
    .option('--layers <layers>', 'comma-separated: conceptual,logical (default logical)', list);
  leaf(add, 'attribute <file> <name>', 'add an attribute', c.add, (file: string, name: string, o: object) => ({ kind: 'attribute', file, name, ...o }))
    .option('--object <id>', 'owning object (required)')
    .option('--logical-type <type>', 'string, integer, bigint, decimal, … (required)')
    .option('--id <id>')
    .option('--length <n>', 'string length', int)
    .option('--precision <n>', 'decimal precision', int)
    .option('--scale <n>', 'decimal scale', int);
  leaf(add, 'vvl <file> <name>', 'add a code list', c.add, (file: string, name: string, o: object) => ({ kind: 'vvl', file, name, ...o }))
    .option('--id <id>')
    .option('--values <codes>', 'comma-separated codes, in order', list);
  leaf(add, 'rel <file> <name>', 'add a relationship', c.add, (file: string, name: string, o: object) => ({ kind: 'rel', file, name, ...o }))
    .option('--from <id>', '(required)')
    .option('--to <id>', '(required)')
    .option('--cardinality <c>', '1:1, 1:N, M:N … (required)')
    .option('--identifying', "make the foreign key part of the child's (--to object's) key")
    .option('--id <id>');

  const TARGET = 'by ID, by name, or as Object.Attribute';
  leaf(program, 'rename <file> [target] [name]', `rename an object, attribute, relationship or code list, found ${TARGET}; or many at once with --map`, c.rename, (file: string, target: string | undefined, name: string | undefined, o: object) => ({
    file,
    ...(target === undefined ? {} : { target }),
    ...(name === undefined ? {} : { name }),
    ...o,
  }))
    .option('--map <names>', 'rename many at once, all or nothing: a file with "old name,new name" per line, e.g. a spreadsheet saved as CSV')
    .option('--physical', 'rename the table or column too when its name is pinned')
    .option('--keep-physical', 'keep the table and column names as they are, by pinning them')
    .option('--dry-run', 'report the change; write nothing');
  leaf(program, 'unpin <file> [names...]', `let table and column names that were kept, e.g. by an import, follow the names in the model again; for the whole model, or for objects (with their columns), attributes and relationships, found ${TARGET}`, c.unpin, (file: string, names: string[], o: object) => ({
    file,
    ...(names.length ? { names } : {}),
    ...o,
  })).option('--dry-run', 'report the change; write nothing');
  leaf(program, 'set <file> <target> <field=value...>', `set fields of one element, found ${TARGET}; field= clears one; identifying=true|false puts a relationship's foreign key in the child's key`, c.set, (file: string, target: string, fields: string[], o: object) => ({
    file,
    target,
    fields: Object.fromEntries(fields.map(assignment)),
    ...o,
  })).option('--dry-run', 'report the change; write nothing');

  const registry = program.command('registry').description('manage registry.json');
  leaf(registry, 'add <id> <path>', 'register a model (creates registry.json if none is found)', c.registryAdd, (id: string, path: string, o: object) => ({
    id,
    path,
    ...o,
  }))
    .option('--ontology <path>')
    .option('--registry <path>');
  leaf(registry, 'link <from> <to>', 'add a cross-model link', c.registryLink, (from: string, to: string, o: object) => ({ from, to, ...o }))
    .option('--relationship <name>', '(required)')
    .option('--cardinality <c>', '(required)')
    .option('--owner <modelId>', 'model whose physical layer realizes the link (with --pattern)')
    .option('--pattern <pattern>', 'bridge or fk (with --owner)')
    .option('--id <id>')
    .option('--registry <path>');
  leaf(registry, 'list', 'list models and links', c.registryList, (o: object) => o).option('--registry <path>');
  leaf(program, 'compile <target> [args...]', 'compile a model with a compile target: stc compile <target> <file> [target options]', c.compile, (target: string, rest: string[], o: object) =>
    compileInput(targets, target, rest, o),
  )
    .alias('generate')
    .allowUnknownOption() // target options (from its optionsSchema) pass through to compileInput
    .option('--out <dir>', 'directory to write the artifacts under (default: current directory)')
    .option('--registry [path]', 'resolve cross-model refs via registry.json (walks up when no path is given)')
    .addHelpText('after', () => {
      const named = targets.list().filter((t) => argv.includes(t.id));
      return targetHelp(named.length ? named : targets.list());
    });
  const imp = program.command('import').description('import an existing schema as logical objects');
  leaf(imp, 'ddl <file>', 'import Databricks DDL (CREATE TABLE/VIEW, ALTER TABLE ADD CONSTRAINT) into a new or existing model', c.importDdl, (file: string, o: object) => ({ file, ...o }))
    .option('--into <model>', 'add to this existing model file')
    .option('--out <file>', 'new model file (default <id>.model.json)')
    .option('--id <modelId>', "new model's ID (default the first table's schema)")
    .option('--unpin', 'let table and column names follow the names in the model, instead of keeping the old ones');
  leaf(imp, 'unity-catalog', 'import a Unity Catalog schema via read-only information_schema queries (Databricks SQL Statement API)', c.importUnityCatalog, (o: object) => o)
    .option('--warehouse <id>', 'SQL warehouse ID (required)')
    .option('--catalog <catalog>', '(required)')
    .option('--schema <schema>', '(required)')
    .option('--into <model>', 'add to this existing model file')
    .option('--out <file>', 'new model file (default <id>.model.json)')
    .option('--id <modelId>', "new model's ID (default the schema)")
    .option('--unpin', 'let table and column names follow the names in the model, instead of keeping the old ones');
  leaf(program, 'schema <name>', 'print a published JSON Schema', c.schema, (name: string) => ({ name }));
  leaf(program, 'explain [code]', "a diagnostic code's severity, fix and explanation; every code when none is given", c.explain, (code: string | undefined) =>
    code === undefined ? {} : { code },
  );

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (e) {
    if (!(e instanceof CommanderError)) throw e;
    if (e.exitCode === 0) return { exitCode: 0, stdout, stderr }; // --help, --version
    return json ? { exitCode: 2, stdout: renderJson(usage(e.message)), stderr: '' } : { exitCode: 2, stdout, stderr: stderr || `${e.message}\n` };
  }
  if (!out) return { exitCode: 2, stdout, stderr: stderr + program.helpInformation() }; // a group without a subcommand
  const { spec, result } = out;
  if (json) return { exitCode: result.exitCode, stdout: renderJson(result), stderr: '' };
  const text = renderHuman(spec, result);
  return result.ok ? { exitCode: 0, stdout: text, stderr: '' } : { exitCode: result.exitCode, stdout: '', stderr: text };
}
