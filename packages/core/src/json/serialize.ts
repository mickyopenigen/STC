import type { CollectionSpec, DocumentKind } from '../doc/kind.js';
import { toPointer } from '../validate/codes.js';

/**
 * The only producer of file text. Canonical form: normalize(), top-level keys in sectionOrder, all
 * other keys sorted by code unit, byId collections sorted, 2-space indent, LF, trailing newline.
 */
export function serialize<D>(doc: D, kind: DocumentKind<D, never>): string {
  return write(kind.normalize(doc), [], kind, '') + '\n';
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Layout = Pick<DocumentKind<unknown, never>, 'sectionOrder' | 'collections'>;

function write(v: unknown, path: string[], kind: Layout, indent: string): string {
  if (typeof v === 'string' || typeof v === 'boolean' || v === null) return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TypeError(`Cannot serialize ${v} at ${toPointer(path)}`);
    return JSON.stringify(v); // shortest round-trip form; -0 becomes 0
  }
  if (typeof v !== 'object') throw new TypeError(`Cannot serialize ${typeof v} at ${toPointer(path)}`);
  const inner = indent + '  ';

  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    const spec = collectionAt(kind.collections, path);
    const items =
      spec?.order === 'byId'
        ? [...v].sort((a, b) => byCodeUnit(String(a[spec.idKey]), String(b[spec.idKey])))
        : v;
    path.push('*');
    const body = items.map((x) => inner + write(x, path, kind, inner)).join(',\n');
    path.pop();
    return `[\n${body}\n${indent}]`;
  }

  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort(byCodeUnit);
  if (path.length === 0) {
    const first = kind.sectionOrder.filter((k) => keys.includes(k));
    keys.splice(0, keys.length, ...first, ...keys.filter((k) => !first.includes(k)));
  }
  if (keys.length === 0) return '{}';
  const body = keys.map((k) => {
    path.push(k);
    const s = `${inner}${JSON.stringify(k)}: ${write(rec[k], path, kind, inner)}`;
    path.pop();
    return s;
  });
  return `{\n${body.join(',\n')}\n${indent}}`;
}

function collectionAt(specs: readonly CollectionSpec[], path: readonly string[]): CollectionSpec | undefined {
  const p = toPointer(path);
  return specs.find((s) => s.pointer === p);
}
