import { dirname, relative, resolve, sep } from 'node:path';
import { createRegistryView, load, modelKind, registryKind, schemaDiagnostics, type Diagnostic, type ErrorCode, type RegistryView } from '@stc/core';
import type { ModelDoc, RegistryDoc, SchemaError } from '@stc/schema';
import type { TargetRegistry } from '@stc/generators';
import { HostError, type Host } from './host.js';

/** Core's catalogue plus the two shell-only codes (no core fixture can produce them). */
export type CliDiagnostic = Omit<Diagnostic, 'code' | 'range'> & { code: ErrorCode | 'CLI_USAGE' | 'CLI_IO' };

export interface CommandContext {
  host: Host;
  targets: TargetRegistry;
}

export interface CommandResult<O = Record<string, unknown>> {
  ok: boolean;
  exitCode: 0 | 1 | 2 | 3;
  data?: O;
  diagnostics: CliDiagnostic[];
  writes: string[];
  /** Lines for the human renderer only; `renderJson` leaves them out. */
  report?: string[];
}

export interface CommandSpec<I = never, O = Record<string, unknown>> {
  name: string;
  /** The JSON Schema from @stc/schema (commands.schema.v1.json); P2's MCP tool schema comes from it too. */
  inputSchema: object;
  validateInput: { (v: unknown): boolean; errors?: SchemaError[] | null };
  run(input: I, ctx: CommandContext): Promise<CommandResult<O>>;
  renderHuman(result: CommandResult<O>): string;
}

export const usage = (message: string): CommandResult<never> => ({
  ok: false,
  exitCode: 2,
  diagnostics: [{ code: 'CLI_USAGE', severity: 'error', path: '', objectId: null, message }],
  writes: [],
});

/** Validates the input against the spec's schema (exit 2), runs it, and maps Host failures to exit 3. */
export async function execute<I, O>(spec: CommandSpec<I, O>, input: unknown, ctx: CommandContext): Promise<CommandResult<O>> {
  const bad = schemaDiagnostics(spec.validateInput, input);
  if (bad.length) return { ...usage(''), diagnostics: bad.map((d) => ({ ...d, code: 'CLI_USAGE', message: `${d.path || 'input'}: ${d.message}` })) };
  try {
    return await spec.run(input as I, ctx);
  } catch (e) {
    if (!(e instanceof HostError)) throw e;
    const file = rel(ctx.host, e.path);
    const d: CliDiagnostic = { code: 'CLI_IO', severity: 'error', path: '', objectId: null, message: e.message, file };
    return { ok: false, exitCode: 3, diagnostics: [e.hint === undefined ? d : { ...d, hint: e.hint }], writes: [] };
  }
}

/** Exit 1 when any diagnostic is an error, else 0. */
export function finish<O>(data: O | undefined, diagnostics: CliDiagnostic[], writes: string[] = []): CommandResult<O> {
  const ok = !diagnostics.some((d) => d.severity === 'error');
  return { ok, exitCode: ok ? 0 : 1, data, diagnostics, writes };
}

export const fail = (diagnostics: CliDiagnostic[]): CommandResult<never> => finish<never>(undefined, diagnostics);

/** Paths in output are relative to the cwd with '/' separators, so --json is stable across machines. */
export function rel(host: Host, path: string): string {
  return relative(host.cwd(), path).split(sep).join('/') || '.';
}

export const abs = (host: Host, path: string): string => resolve(host.cwd(), path);

export const inFile = (file: string) => (d: CliDiagnostic): CliDiagnostic => ({ ...d, file });

export type DocKind = 'model' | 'registry' | 'ontology';

export function kindOf(path: string): DocKind {
  return /(^|[\\/.])registry\.json$/.test(path) ? 'registry' : path.endsWith('.ontology.json') ? 'ontology' : 'model';
}

export interface LoadedRegistry {
  path: string;
  text: string;
  doc: RegistryDoc;
  view: RegistryView;
  /** Text of every registered model and ontology file, by absolute path. */
  files: Map<string, string>;
}

/**
 * Reads a registry and every file it registers. Models that do not load are left out of the view
 * (their own diagnostics come from validating them). Missing files throw HostError.
 */
export async function loadRegistry(host: Host, path: string): Promise<{ ok: true; reg: LoadedRegistry } | { ok: false; errors: CliDiagnostic[] }> {
  const text = await host.readText(path);
  const r = load(text, registryKind);
  if (!r.ok) return { ok: false, errors: r.errors.map(inFile(rel(host, path))) };
  const files = new Map<string, string>();
  const models = new Map<string, ModelDoc>();
  for (const m of r.doc.models) {
    const file = resolve(dirname(path), m.path);
    const text = await host.readText(file);
    files.set(file, text);
    const loaded = load(text, modelKind);
    if (loaded.ok) models.set(m.id, loaded.doc);
    if (m.ontology !== undefined) {
      const ont = resolve(dirname(path), m.ontology);
      files.set(ont, await host.readText(ont));
    }
  }
  return { ok: true, reg: { path, text, doc: r.doc, view: createRegistryView(r.doc, models), files } };
}

/** `--registry <path>`, `--registry` (walk up from `from`), or undefined when not asked for. */
export async function registryPath(host: Host, opt: string | boolean | undefined, from: string): Promise<string | undefined> {
  if (typeof opt === 'string') return abs(host, opt);
  if (!opt) return undefined;
  const found = await host.findUp('registry.json', from);
  if (!found) throw new HostError(resolve(from, 'registry.json'), 'no registry.json found here or in any parent directory');
  return found;
}
