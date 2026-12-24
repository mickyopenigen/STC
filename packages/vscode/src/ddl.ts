// The Import and Compile Databricks DDL commands' work, free of VS Code so it is testable: the same pure steps as
// `stc import ddl` (create mode) and `stc compile ddl-databricks --mode create` (golden rule 3: no shelling out).
import { applyText, load, modelKind, physicalizeText, validateText, type Diagnostic, type RegistryView } from '@stc/core';
import { ddlDatabricks, ddlForSelection, ddlSettings, parseDatabricksDdl, planImport, reportImport, type Artifact, type ImportReportItem } from '@stc/generators';
import type { ModelDoc, ModelOp } from '@stc/schema';

type Result<T> = ({ ok: true } & T) | { ok: false; errors: Diagnostic[] };

/** A new model from DDL text: plan, apply, physicalize, validate, verify; nothing invalid comes back. */
export function importDdl(sql: string): Result<{ modelId: string; text: string; unmapped: ImportReportItem[]; residuals: ImportReportItem[]; report: string[] }> {
  const ir = parseDatabricksDdl(sql);
  const plan = planImport(ir);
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
  const applied = applyText('model', JSON.stringify(doc), plan.ops);
  if (!applied.ok) return applied;
  const phys = physicalizeText(applied.text);
  if (!phys.ok) return phys;
  const errors = validateText('model', phys.text, { gate: 'validate' }).filter((d) => d.severity === 'error');
  if (errors.length) return { ok: false, errors };
  const { residuals, lines } = reportImport(ir, plan.unmapped, (load(phys.text, modelKind) as { doc: ModelDoc }).doc, undefined);
  return { ok: true, modelId: plan.modelId, text: phys.text, unmapped: plan.unmapped, residuals, report: lines };
}

/**
 * Create-mode Databricks DDL for a valid model with a current physical layer: deploy.sql and tables/*.sql, or with
 * `selected` (object or table IDs) one script for only those, and no artifact when they have no table.
 */
export function compileDdl(text: string, registry: RegistryView | undefined, selected: readonly string[] = []): Result<{ artifacts: Artifact[] }> {
  const errors = validateText('model', text, { gate: 'validate', registry }).filter((d) => d.severity === 'error');
  if (errors.length) return { ok: false, errors };
  const model = (load(text, modelKind) as { doc: ModelDoc }).doc;
  // Catalog, schema and CHECKs come from the model's settings, as in the CLI without flags.
  const options = { mode: 'create' } as const;
  const refused = (ddlDatabricks.check?.(model, registry, options) ?? []).filter((d) => d.severity === 'error');
  if (refused.length) return { ok: false, errors: refused };
  if (!selected.length) return { ok: true, artifacts: ddlDatabricks.compile(model, registry, options) };
  const script = ddlForSelection(model, registry, selected);
  return { ok: true, artifacts: script ? [script] : [] };
}

type DdlSettings = ReturnType<typeof ddlSettings>;

/** The model's catalog, schema and CHECK settings with defaults filled in; undefined when the text does not load. */
export function readDdlSettings(text: string): DdlSettings | undefined {
  const r = load(text, modelKind);
  return r.ok ? ddlSettings(r.doc) : undefined;
}

/** The op that saves one setting in the model and keeps the others; `undefined` goes back to the default. */
export function ddlSettingOp(text: string, change: Partial<DdlSettings>): ModelOp {
  const r = load(text, modelKind);
  const ddl = Object.fromEntries(Object.entries({ ...(r.ok ? r.doc.settings.ddl : {}), ...change }).filter(([, v]) => v !== undefined));
  return Object.keys(ddl).length ? { op: 'updateSettings', set: { ddl } } : { op: 'updateSettings', unset: ['ddl'] };
}
