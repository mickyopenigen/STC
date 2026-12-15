import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { EdgeData } from '../view/graph.js';

/** SVG marker defs for crow's-foot ends; render once per canvas. Tip sits at x=20, on the node border. */
export function CrowsFootMarkers() {
  return (
    <svg className="stc-markers" aria-hidden="true" width="0" height="0">
      <defs>
        <marker id="stc-one" viewBox="0 0 20 20" refX="20" refY="10" markerWidth="20" markerHeight="20" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M0 10H20M13 3V17" className="stc-marker" />
        </marker>
        <marker id="stc-many" viewBox="0 0 20 20" refX="20" refY="10" markerWidth="20" markerHeight="20" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M0 10H20M8 10L20 2M8 10L20 18" className="stc-marker" />
        </marker>
      </defs>
    </svg>
  );
}

export const CrowsFootEdge = memo(function CrowsFootEdge(props: EdgeProps<Edge<EdgeData>>) {
  const [path, labelX, labelY] = getSmoothStepPath(props);
  const data = props.data!;
  return (
    <>
      <BaseEdge id={props.id} path={path} className="stc-edge" markerStart={`url(#stc-${data.fromEnd})`} markerEnd={`url(#stc-${data.toEnd})`} />
      <EdgeLabelRenderer>
        <div className="stc-edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
          {data.label}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
