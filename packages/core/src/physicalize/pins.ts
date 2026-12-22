import type { ModelDoc, ModelOp } from '@stc/schema';

/** A physical name written into the model in place of the one generated from the logical name. */
export interface NamePin {
  /** Whose name is pinned: an object or relationship (table), an attribute (column) or a relationship (FK column). */
  element: string;
  /** The object or relationship whose physicalization holds the pin. */
  target: string;
  kind: 'table' | 'column' | 'foreignKey';
  /** Pointer to the pinned name. */
  path: string;
  name: string;
}

/** Every pinned table, column and FK column name in the model, in document order. Registry links' pins live in the registry. */
export function namePins(model: ModelDoc): NamePin[] {
  const out: NamePin[] = [];
  const add = (base: string, target: string, element: string, kind: NamePin['kind'], name: string | undefined, at: string): void => {
    if (name !== undefined) out.push({ element, target, kind, path: `${base}/physicalization/params/${at}`, name });
  };
  model.objects.forEach((o, i) => {
    const p = o.physicalization?.params;
    add(`/objects/${i}`, o.id, o.id, 'table', p?.tableName, 'tableName');
    p?.columns?.forEach((c, k) => add(`/objects/${i}`, o.id, c.attr, 'column', c.physicalName, `columns/${k}/physicalName`));
  });
  model.relationships.forEach((r, i) => {
    const p = r.physicalization?.params;
    add(`/relationships/${i}`, r.id, r.id, 'table', p?.tableName, 'tableName');
    p?.fkColumns?.forEach((c, k) => add(`/relationships/${i}`, r.id, r.id, 'foreignKey', c.name, `fkColumns/${k}/name`));
  });
  return out;
}

/** The ops that remove `pins` (one op per target), so those names are generated again. Other settings, e.g. physicalType, stay. */
export function unpinOps(model: ModelDoc, pins: readonly NamePin[]): ModelOp[] {
  const paths = new Set(pins.map((p) => p.path));
  const visit = (section: 'objects' | 'relationships') => (e: { id: string; physicalization?: object }, i: number): ModelOp[] => {
    const base = `/${section}/${i}/physicalization/params`;
    const { params: old, ...rest } = (e.physicalization ?? {}) as { params?: Record<string, unknown> };
    if (!old || !pins.some((p) => p.path.startsWith(`${base}/`))) return [];
    const params = { ...old };
    if (paths.has(`${base}/tableName`)) delete params.tableName;
    const list = (key: 'columns' | 'fkColumns', without: (entry: Record<string, unknown>) => object[]): void => {
      const field = key === 'columns' ? 'physicalName' : 'name';
      const entries = params[key] as Record<string, unknown>[] | undefined;
      const left = entries?.flatMap((c, k) => (paths.has(`${base}/${key}/${k}/${field}`) ? without(c) : [c]));
      if (left?.length) params[key] = left;
      else if (entries?.length) delete params[key];
    };
    // A column entry with only `attr` left overrides nothing; an FK column entry is nothing but a name.
    list('columns', (entry) => {
      const c = { ...entry };
      delete c.physicalName;
      return Object.keys(c).length > 1 ? [c] : [];
    });
    list('fkColumns', () => []);
    const next = { ...rest, ...(Object.keys(params).length ? { params } : {}) };
    return [{ op: 'setPhysicalization', target: e.id, physicalization: Object.keys(next).length ? next : null } as ModelOp];
  };
  return [...model.objects.flatMap(visit('objects')), ...model.relationships.flatMap(visit('relationships'))];
}
