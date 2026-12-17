import type { ModelDoc } from '@stc/schema';
import { fromPointer, type Fix } from '../validate/codes.js';

/**
 * A setPhysicalization fix for the target at `pointer` (/objects|relationships/<i>/physicalization/...): sets the value
 * there, or removes it (and any params left empty) when `value` is undefined. Then physicalize, so the fix clears.
 */
export function physicalizationFix(model: ModelDoc, pointer: string, title: string, value?: unknown): Fix[] {
  const [section, i, head, ...rest] = fromPointer(pointer);
  if ((section !== 'objects' && section !== 'relationships') || head !== 'physicalization' || !rest.length) return [];
  const target = model[section][Number(i)];
  if (!target) return [];
  const p = JSON.parse(JSON.stringify(target.physicalization ?? {})) as Record<string, unknown>;
  const chain: Record<string, unknown>[] = [p];
  for (const k of rest.slice(0, -1)) {
    const next = chain[chain.length - 1]![k];
    if (typeof next !== 'object' || next === null) return [];
    chain.push(next as Record<string, unknown>);
  }
  const last = rest[rest.length - 1]!;
  const node = chain[chain.length - 1]!;
  if (value !== undefined) node[last] = value;
  else if (Array.isArray(node)) node.splice(Number(last), 1);
  else delete node[last];
  // Drop containers the removal left empty (e.g. params: {}), which the schema may reject.
  for (let d = chain.length - 1; d > 0 && Object.keys(chain[d]!).length === 0; d--) delete chain[d - 1]![rest[d - 1]!];
  const physicalization = Object.keys(p).length ? p : null;
  return [{ title, ops: [{ op: 'setPhysicalization', target: target.id, physicalization }], physicalize: true }];
}
