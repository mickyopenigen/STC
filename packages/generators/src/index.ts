import type { Diagnostic, RegistryView } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { ddlDatabricks } from './ddl-databricks.js';

export { ddlDatabricks, ddlForSelection, ddlSettings, type DdlDatabricksOptions } from './ddl-databricks.js';

/** One output file of a compile target. */
export interface Artifact {
  /** POSIX, relative to the output directory; no `..` segments. */
  path: string;
  mediaType: string;
  /** LF line endings and a trailing newline. */
  content: string;
}

/** A compile target (D35): a pure function from a model to artifacts. Physicalization is not one; it lives in core. */
export interface CompileTarget<Opt = unknown> {
  /** Also the CLI name: `stc compile <id>`. */
  id: string;
  kind: 'ddl' | 'semantic' | 'dq' | 'policy' | 'contract' | 'pipeline';
  version: string;
  /**
   * JSON Schema (draft 2020-12) for `options`; the command layer validates against it before `check`/`compile`.
   * A string option `from` (a model file or Git ref) is then replaced by that model, loaded by the host.
   */
  optionsSchema: object;
  /** Refusals before compiling; any error-severity diagnostic stops the compile. */
  check?(model: ModelDoc, registry: RegistryView | undefined, options: Opt): Diagnostic[];
  compile(model: ModelDoc, registry: RegistryView | undefined, options: Opt): Artifact[];
}

export interface TargetRegistry {
  get(id: string): CompileTarget | undefined;
  /** Sorted by id. */
  list(): CompileTarget[];
}

export function createTargetRegistry(targets: readonly CompileTarget[]): TargetRegistry {
  const byId = new Map<string, CompileTarget>();
  for (const t of targets) {
    if (byId.has(t.id)) throw new Error(`Duplicate compile target id '${t.id}'.`);
    byId.set(t.id, t);
  }
  const sorted = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { get: (id) => byId.get(id), list: () => [...sorted] };
}

/** Targets shipped with STC. */
export const builtinTargets: readonly CompileTarget[] = [ddlDatabricks as CompileTarget];
export { parseDatabricksDdl, type ImportIR, type ImportReportItem, type IrCheck, type IrColumn, type IrForeignKey, type IrKey, type IrName, type IrTable, type IrView } from './ddl-parse.js';
export { planImport, reportImport, verifyImport, type ImportPlan, type ImportReport, type PlanImportOptions } from './import-plan.js';
export { irFromUnityCatalog, unityCatalogQueries, type UcRow, type UcRows } from './uc-import.js';
export { renderDiffHtml, renderDiffMarkdown, type DiffRenderInput } from './diff-render.js';
