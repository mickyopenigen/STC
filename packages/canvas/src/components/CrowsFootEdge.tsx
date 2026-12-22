import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { EdgeData, End, Mark } from '../view/graph.js';
import type { ProblemCounts } from '../view/problems.js';
import { ProblemBadge } from './Problems.js';

// Marker paths in a 30x20 box whose tip (x=30) sits on the node border: the cardinality symbol next to
// the node, the optionality symbol (D58) further out.
const END_PATH: Record<End, string> = { one: 'M0 10H30M23 3V17', many: 'M0 10H30M18 10L30 2M18 10L30 18' };
const MARK_PATH: Record<Mark, string> = { optional: 'M15 10a4 4 0 1 1-8 0a4 4 0 1 1 8 0', mandatory: 'M13 3V17' };
const MARKS: (Mark | undefined)[] = [undefined, 'optional', 'mandatory'];

/** Marker id for one edge end. */
export const markerId = (end: End, mark?: Mark): string => `stc-${end}${mark ? `-${mark}` : ''}`;

/** SVG marker defs for crow's-foot ends, with or without an optionality mark; render once per canvas. */
export function CrowsFootMarkers() {
  return (
    <svg className="stc-markers" aria-hidden="true" width="0" height="0">
      <defs>
        {(['one', 'many'] as const).flatMap((end) =>
          MARKS.map((m) => (
            <marker
              key={markerId(end, m)}
              id={markerId(end, m)}
              viewBox="0 0 30 20"
              refX="30"
              refY="10"
              markerWidth="30"
              markerHeight="20"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d={m ? END_PATH[end] + MARK_PATH[m] : END_PATH[end]} className="stc-marker" />
            </marker>
          )),
        )}
        {/* Generalisation (#147): a hollow triangle pointing at the supertype. */}
        <marker id="stc-generalisation" viewBox="0 0 30 20" refX="30" refY="10" markerWidth="30" markerHeight="20" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M0 10H12M12 2L30 10L12 18Z" className="stc-marker stc-marker-hollow" />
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
      {/* The title is the hover tooltip for the line too (the sentence, #209, and which end holds the FK, #145). */}
      <g>
        {data.title && <title>{data.title}</title>}
        <BaseEdge
          id={props.id}
          path={path}
          className="stc-edge"
          markerStart={`url(#${markerId(data.fromEnd, data.fromMark)})`}
          markerEnd={`url(#${markerId(data.toEnd, data.toMark)})`}
        />
      </g>
      <EdgeLabelRenderer>
        <div className="stc-edge-label nodrag nopan" title={data.title} style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
          {data.label}
          <ProblemBadge counts={data.problems as ProblemCounts | undefined} />
        </div>
      </EdgeLabelRenderer>
    </>
  );
});

/** Supertype (source) -> subtype (target): a plain line with a hollow triangle at the supertype. Not a relationship. */
export const GeneralisationEdge = memo(function GeneralisationEdge(props: EdgeProps<Edge<{ label: string }>>) {
  const [path] = getSmoothStepPath(props);
  return (
    <g>
      <title>{props.data?.label}</title>
      <BaseEdge id={props.id} path={path} className="stc-edge" markerStart="url(#stc-generalisation)" />
    </g>
  );
});
