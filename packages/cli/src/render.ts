import { CODES, serialize, type CodeInfo, type DocumentKind } from '@stc/core';
import type { CliDiagnostic, CommandResult, CommandSpec } from './command.js';

// The canonical serializer only reads normalize, sectionOrder and collections; a result has no ID collections.
const layout = (sectionOrder: readonly string[]) =>
  ({ sectionOrder, collections: [], normalize: (d: unknown) => d }) as Pick<DocumentKind<unknown, never>, 'sectionOrder' | 'collections' | 'normalize'> as DocumentKind<unknown, never>;
const RESULT = layout(['ok', 'exitCode', 'data', 'diagnostics', 'writes']);
const PLAIN = layout([]);

/** Canonical JSON text of any value (sorted keys, 2-space indent, trailing newline). */
export const toJson = (value: unknown): string => serialize(value, PLAIN);

/** What `--json` prints, and (P2) what MCP returns. */
export const renderJson = (result: CommandResult<unknown>): string => serialize({ ...result, report: undefined }, RESULT);

/** `severity CODE path (op n): message`, then an indented `fix:` line (the hint, else the code's generic fix). */
const lines = (d: CliDiagnostic, indent: string): string[] => {
  const fix = d.hint ?? (CODES as Record<string, CodeInfo | undefined>)[d.code]?.fix;
  const head = `${indent}${d.severity} ${d.code}${d.path ? ` ${d.path}` : ''}${d.opIndex === undefined ? '' : ` (op ${d.opIndex})`}: ${d.message}`;
  return fix ? [head, `${indent}  fix: ${fix}`] : [head];
};

/** More warnings of one code than this in one file print as one: they mostly have one cause and one fix. */
const LISTED = 3;

/** The lines of one file's diagnostics: every error, and warnings that repeat as one item with the first few as examples. */
function fileLines(ds: readonly CliDiagnostic[], indent: string): string[] {
  const done = new Set<string>();
  return ds.flatMap((d) => {
    const same = d.severity === 'error' ? [] : ds.filter((x) => x.code === d.code && x.severity === d.severity);
    if (same.length <= LISTED) return lines(d, indent);
    if (done.has(d.code)) return [];
    done.add(d.code);
    const fix = (CODES as Record<string, CodeInfo | undefined>)[d.code]?.fix;
    return [
      `${indent}${d.severity} ${d.code}: ${same.length} of these`,
      ...same.slice(0, LISTED).map((x) => `${indent}  ${x.path ? `${x.path}: ` : ''}${x.message}`),
      `${indent}  and ${same.length - LISTED} more (--json lists them all)`,
      ...(fix ? [`${indent}  fix: ${fix}`] : []),
    ];
  });
}

/** Diagnostics grouped by file, in first-seen order; ones without a file come first-seen too, unindented and with no header. */
function diagnosticLines(diagnostics: readonly CliDiagnostic[]): string[] {
  const groups = new Map<string, CliDiagnostic[]>();
  for (const d of diagnostics) groups.set(d.file ?? '', [...(groups.get(d.file ?? '') ?? []), d]);
  return [...groups].flatMap(([file, ds]) => (file ? [file, ...fileLines(ds, '  ')] : fileLines(ds, '')));
}

export function renderHuman<I, O>(spec: CommandSpec<I, O>, result: CommandResult<O>): string {
  const text = [spec.renderHuman(result), ...diagnosticLines(result.diagnostics)].filter(Boolean).join('\n');
  return text ? text + '\n' : '';
}
