import { serialize, type DocumentKind } from '@stc/core';
import type { CliDiagnostic, CommandResult, CommandSpec } from './command.js';

// The canonical serializer only reads normalize, sectionOrder and collections; a result has no ID collections.
const layout = (sectionOrder: readonly string[]) =>
  ({ sectionOrder, collections: [], normalize: (d: unknown) => d }) as Pick<DocumentKind<unknown, never>, 'sectionOrder' | 'collections' | 'normalize'> as DocumentKind<unknown, never>;
const RESULT = layout(['ok', 'exitCode', 'data', 'diagnostics', 'writes']);
const PLAIN = layout([]);

/** Canonical JSON text of any value (sorted keys, 2-space indent, trailing newline). */
export const toJson = (value: unknown): string => serialize(value, PLAIN);

/** What `--json` prints, and (P2) what MCP returns. */
export const renderJson = (result: CommandResult<unknown>): string => serialize(result, RESULT);

const line = (d: CliDiagnostic): string =>
  `${d.file ? `${d.file}: ` : ''}${d.severity} ${d.code}${d.path ? ` ${d.path}` : ''}${d.opIndex === undefined ? '' : ` (op ${d.opIndex})`}: ${d.message}`;

export function renderHuman<I, O>(spec: CommandSpec<I, O>, result: CommandResult<O>): string {
  const text = [spec.renderHuman(result), ...result.diagnostics.map(line)].filter(Boolean).join('\n');
  return text ? text + '\n' : '';
}
