// An imported object from another model (SPEC §5): read-only here. It has no op constructors; the only
// action is opening the model that owns it.
import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { GhostNodeData } from '../view/graph.js';
import { useCanvasEnv } from './context.js';
import { Anchors, AttrList } from './ObjectNode.js';

export const GhostNode = memo(function GhostNode({ data }: NodeProps<Node<GhostNodeData>>) {
  const { host } = useCanvasEnv();
  const open = () => host.post({ type: 'goToSource', location: { file: 'model', modelId: data.modelId, id: data.objectId, path: data.path } });
  return (
    <div
      className="stc-node stc-node-ghost"
      role="group"
      aria-label={`Imported object ${data.name} from ${data.modelId} (read-only)`}
      title="Not a drop target: a relationship to another model's object is a registry link."
    >
      <Anchors />
      <div className="stc-node-header" title={data.name}>
        {data.name} <span className="stc-chip">{data.modelId}</span>
      </div>
      {data.attributes && <AttrList rows={data.attributes} />}
      <button type="button" className="stc-link stc-ghost-open nodrag" onClick={open} aria-label={`Open source model ${data.modelId}`}>
        Open source model
      </button>
    </div>
  );
});
