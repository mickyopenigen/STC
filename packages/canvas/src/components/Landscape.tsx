// Registry landscape: models as clusters, registry links between their objects. Display-only.
import { memo, useMemo } from 'react';
import { Background, Controls, ReactFlow, type ColorMode, type Node, type NodeProps } from '@xyflow/react';
import type { ModelDoc, RegistryDoc } from '@stc/schema';
import type { GhostObject } from '../protocol.js';
import { GRID } from '../view/graph.js';
import { landscapeGraph, type ClusterNode, type MemberNode } from '../view/landscape.js';
import { CrowsFootEdge } from './CrowsFootEdge.js';
import { Anchors } from './ObjectNode.js';

const Cluster = memo(function Cluster({ data }: NodeProps<Node<ClusterNode['data']>>) {
  return (
    <div className={data.current ? 'stc-cluster stc-cluster-current' : 'stc-cluster'} role="group" aria-label={`Model ${data.modelId}`}>
      <div className="stc-cluster-label">{data.modelId}</div>
    </div>
  );
});

const Member = memo(function Member({ data }: NodeProps<Node<MemberNode['data']>>) {
  return (
    <div className="stc-node stc-member" title={data.name}>
      <Anchors />
      <div className="stc-node-header">{data.name}</div>
    </div>
  );
});

const nodeTypes = { cluster: Cluster, member: Member };
const edgeTypes = { crowsfoot: CrowsFootEdge };

export function Landscape({ registry, doc, ghosts, colorMode }: { registry: RegistryDoc; doc?: ModelDoc; ghosts?: readonly GhostObject[]; colorMode?: ColorMode }) {
  const graph = useMemo(() => landscapeGraph(registry, doc, ghosts), [registry, doc, ghosts]);
  return (
    <div className="stc-flow" aria-label="Registry landscape">
      <ReactFlow
        nodes={graph.nodes}
        edges={graph.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={colorMode}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        fitView
        minZoom={0.1}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={GRID} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
