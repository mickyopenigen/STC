// Pure projection of the registry onto the landscape view: one cluster per model, holding the objects
// that registry links connect, with the links as edges. Read-only; deterministic grid placement.
import type { ModelDoc, RegistryDoc } from '@stc/schema';
import type { GhostObject } from '../protocol.js';
import { ends, GRID, NODE_W, type EdgeData } from './graph.js';
import { relationshipSentence } from './sentence.js';

const PAD = 2 * GRID;
const ROW = 3 * GRID;
const CLUSTER_W = NODE_W + 2 * PAD;

export interface ClusterNode {
  id: string;
  type: 'cluster';
  position: { x: number; y: number };
  data: { modelId: string; current: boolean; [key: string]: unknown };
  style: { width: number; height: number };
}

export interface MemberNode {
  /** Qualified object ref `<modelId>:<objectId>`. */
  id: string;
  type: 'member';
  parentId: string;
  extent: 'parent';
  position: { x: number; y: number };
  data: { name: string; [key: string]: unknown };
}

export interface LandscapeGraph {
  nodes: (ClusterNode | MemberNode)[];
  edges: { id: string; source: string; target: string; type: 'crowsfoot'; ariaLabel: string; data: EdgeData }[];
}

export function landscapeGraph(registry: RegistryDoc, doc?: ModelDoc, ghosts: readonly GhostObject[] = []): LandscapeGraph {
  const nameOf = (ref: string): string => {
    const [modelId, objectId] = ref.split(':') as [string, string];
    const local = modelId === doc?.model.id ? doc.objects.find((o) => o.id === objectId) : undefined;
    return local?.name ?? ghosts.find((g) => g.ref === ref)?.object.name ?? objectId;
  };
  const members = new Map<string, string[]>(registry.models.map((m) => [m.id, []]));
  for (const l of registry.links) {
    for (const ref of [l.from, l.to]) {
      const list = members.get(ref.slice(0, ref.indexOf(':')));
      if (list && !list.includes(ref)) list.push(ref);
    }
  }
  const nodes: LandscapeGraph['nodes'] = [];
  registry.models.forEach((m, i) => {
    const refs = members.get(m.id)!;
    const cluster = `model:${m.id}`;
    nodes.push({
      id: cluster,
      type: 'cluster',
      position: { x: i * (CLUSTER_W + 2 * GRID), y: 0 },
      data: { modelId: m.id, current: m.id === doc?.model.id },
      style: { width: CLUSTER_W, height: PAD + Math.max(refs.length, 1) * ROW + GRID },
    });
    refs.forEach((ref, j) =>
      nodes.push({ id: ref, type: 'member', parentId: cluster, extent: 'parent', position: { x: PAD, y: PAD + j * ROW }, data: { name: nameOf(ref) } }),
    );
  });
  const shown = new Set(nodes.map((n) => n.id));
  const edges = registry.links.filter((l) => shown.has(l.from) && shown.has(l.to)).map((l) => ({
    id: l.id,
    ariaLabel: `${l.relationship}. ${relationshipSentence(l, nameOf(l.from), nameOf(l.to))}`,
    source: l.from,
    target: l.to,
    type: 'crowsfoot' as const,
    data: { label: l.relationship, ...ends(l.cardinality), title: relationshipSentence(l, nameOf(l.from), nameOf(l.to)) },
  }));
  return { nodes, edges };
}
