// What making an object a kind of another does to how the tree is stored (D70, D78). Shared by the CLI and the canvas; it only reads the model.
import type { ModelDoc, ModelObject, ModelOp, ObjectPhysicalization } from '@stc/schema';
import { patternOf, rootOf } from '../physicalize/patterns/subtype.js';

export interface KindEffect {
  /** Ops for the same batch as the new supertype: storage patterns that have to change with it. */
  ops: ModelOp[];
  /** Set when this is the first kind of its tree: the root that starts storing kinds, and how. */
  root?: ModelObject;
  pattern?: ObjectPhysicalization['pattern'];
}

/**
 * The engine stores a table per kind by default, so a pattern is written only when the root gets its first kind and has
 * 1:1 (which history and params write, chosen or not), or when the object stored its own kinds another way: its subtype.*
 * pattern moves to the root, the only one that may have it. A pattern set on a root that has kinds stays.
 */
export function kindEffect(doc: ModelDoc, id: string, supertype: string): KindEffect {
  const o = doc.objects.find((x) => x.id === id);
  const parent = doc.objects.find((x) => x.id === supertype);
  if (!o || !parent?.layers.includes('logical')) return { ops: [] };
  const own = o.physicalization?.pattern.startsWith('subtype.') ? o.physicalization : undefined;
  const ops: ModelOp[] = own ? [{ op: 'setPhysicalization', target: id, physicalization: Object.keys(own).length > 1 ? { ...own, pattern: '1:1' } : null }] : [];
  const root = rootOf(parent, doc.objects);
  if (patternOf(root, doc.objects).startsWith('subtype.') || doc.objects.some((k) => k.supertype === root.id && k.layers.includes('logical'))) return { ops };
  const pattern = own?.pattern ?? 'subtype.split';
  if (root.physicalization || pattern !== 'subtype.split') ops.push({ op: 'setPhysicalization', target: root.id, physicalization: { ...root.physicalization, pattern } });
  return { ops, root, pattern };
}
