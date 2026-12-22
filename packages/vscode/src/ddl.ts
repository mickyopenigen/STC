// The Import and Compile Databricks DDL commands' work, free of VS Code so it is testable: the same pure steps as
// `stc import ddl` (create mode) and `stc compile ddl-databricks --mode create` (golden rule 3: no shelling out).
import { applyText, load, modelKind, physicalizeText, validateText, type Diagnostic, type RegistryView } from '@stc/core';
import { ddlDatabricks, parseDatabricksDdl, planImport, reportImport, type Artifact, type ImportReportItem } from '@stc/generators';
import type { ModelDoc } from '@stc/schema';

type Result<T> = ({ ok: true } & T) | { ok: false; errors: Diagnostic[] };

/** A new model from DDL text: plan, apply, physicalize, validate, verify; nothing invalid comes back. */
export function importDdl(sql: string): Result<{ modelId: string; text: string; unmapped: ImportReportItem[]; residuals: ImportReportItem[]; report: string[] }> {
  const ir = parseDatabricksDdl(sql);
  const plan = planImport(ir);
  const doc: ModelDoc = {
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.11',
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

/** Create-mode Databricks DDL (deploy.sql and tables/*.sql) for a valid model with a current physical layer. */
export function compileDdl(text: string, registry: RegistryView | undefined): Result<{ artifacts: Artifact[] }> {
  const errors = validateText('model', text, { gate: 'validate', registry }).filter((d) => d.severity === 'error');
  if (errors.length) return { ok: false, errors };
  const model = (load(text, modelKind) as { doc: ModelDoc }).doc;
  // The target's option defaults, as the CLI fills them.
  const options = { mode: 'create', catalog: 'main', allowDestructive: false, checks: false } as const;
  const refused = (ddlDatabricks.check?.(model, registry, options) ?? []).filter((d) => d.severity === 'error');
  if (refused.length) return { ok: false, errors: refused };
  return { ok: true, artifacts: ddlDatabricks.compile(model, registry, options) };
}
