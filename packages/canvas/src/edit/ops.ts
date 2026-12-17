// Op batches for canvas actions: one user action = one batch (ARCHITECTURE §9); layout ops live in
// view/layout.ts. These only read the
// model to name targets; core validates and applies. There are deliberately no builders for physical
// elements (D23): nothing here takes a tbl_/col_ id or writes the `physical` section.
import type { DiagramNode, Layer, LogicalType, ModelDoc, ModelOp, ModelOpBatch, ObjectPhysicalization, RelationshipPhysicalization } from '@stc/schema';

export type ElementKind = 'object' | 'attribute' | 'relationship';

/** D49's closed set, for the type picker. */
export const LOGICAL_TYPES = ['string', 'integer', 'bigint', 'decimal', 'boolean', 'date', 'timestamp', 'timestamp_tz', 'binary', 'uuid'] as const satisfies readonly LogicalType[];

const UPDATE = { object: 'updateObject', attribute: 'updateAttribute', relationship: 'updateRelationship' } as const;

export const addObject = (name: string, layer: Layer): ModelOpBatch => [{ op: 'addObject', name, layers: [layer] }];

/** Removes the object together with its local relationships and diagram placements, which would otherwise block it. */
export function removeObject(doc: ModelDoc, id: string): ModelOpBatch {
  return [
    ...doc.relationships.filter((r) => r.from === id || r.to === id).map((r): ModelOp => ({ op: 'removeRelationship', id: r.id })),
    ...doc.diagrams
      .filter((d) => d.nodes.some((n) => n.ref === id))
      .map((d): ModelOp => ({ op: 'setLayout', diagramId: d.id, nodes: d.nodes.filter((n) => n.ref !== id) })),
    { op: 'removeObject', id },
  ];
}

export const addAttribute = (objectId: string, name: string, logicalType: LogicalType): ModelOpBatch => [{ op: 'addAttribute', objectId, name, logicalType }];
export const removeAttribute = (id: string): ModelOpBatch => [{ op: 'removeAttribute', id }];
export const moveAttribute = (id: string, objectId: string, index: number): ModelOpBatch => [{ op: 'moveAttribute', id, toObjectId: objectId, index }];

/** Sets one field, or unsets it when `value` is undefined. A VVL goes through assignVvl. */
export function setField(kind: ElementKind, id: string, key: string, value: unknown): ModelOpBatch {
  if (kind === 'attribute' && key === 'vvlRef') return [{ op: 'assignVvl', attributeId: id, vvlRef: (value as string | undefined) ?? null }];
  return [(value === undefined ? { op: UPDATE[kind], id, unset: [key] } : { op: UPDATE[kind], id, set: { [key]: value } }) as ModelOp];
}

export const setLayers = (id: string, layers: [Layer, ...Layer[]]): ModelOpBatch => [{ op: 'setLayers', id, layers }];

/** A new relationship from a drag between two objects; the user renames it and sets cardinality afterwards. */
export function connect(doc: ModelDoc, from: string, to: string): ModelOpBatch {
  const name = (id: string): string => doc.objects.find((o) => o.id === id)?.name ?? id;
  return [{ op: 'addRelationship', name: `${name(from)} ${name(to)}`, from, to, cardinality: '1:N' }];
}

export const removeRelationship = (id: string): ModelOpBatch => [{ op: 'removeRelationship', id }];

/** A new diagram seeded with `nodes`; core assigns the `dgm_` id from the name. */
export const addDiagram = (name: string, nodes: DiagramNode[]): ModelOpBatch => [{ op: 'addDiagram', name, nodes }];
export const renameDiagram = (id: string, name: string): ModelOpBatch => [{ op: 'updateDiagram', id, set: { name } }];

export const setPhysicalization = (target: string, physicalization: ObjectPhysicalization | RelationshipPhysicalization | null): ModelOpBatch => [
  { op: 'setPhysicalization', target, physicalization },
];
