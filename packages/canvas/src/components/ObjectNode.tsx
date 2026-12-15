import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { AttrRow, ObjectNodeData } from '../view/graph.js';

export function KeyIcon({ kind }: { kind: 'primary' | 'alternate' | 'foreign' }) {
  const label = `${kind} key`;
  return (
    <svg className={`stc-key stc-key-${kind}`} viewBox="0 0 16 16" width="12" height="12" role="img" aria-label={label}>
      <title>{label}</title>
      <circle cx="5" cy="8" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M8.5 8H15M12 8v3M14.5 8v2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** Hidden, non-connectable handles: edges need anchor points, editing them is not offered here. */
export function Anchors() {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} className="stc-anchor" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="stc-anchor" />
    </>
  );
}

export function AttrList({ rows }: { rows: readonly AttrRow[] }) {
  return (
    <ul className="stc-rows">
      {rows.map((a) => (
        <li key={a.id} className="stc-row" title={a.id}>
          <span className="stc-row-key">{a.key && <KeyIcon kind={a.key} />}</span>
          <span className="stc-row-name">
            {a.name}
            {!a.nullable && <span aria-label="required"> *</span>}
          </span>
          <span className="stc-row-type">{a.type}</span>
          {a.vvl !== undefined && (
            <span className="stc-badge" title={`Valid value list: ${a.vvl}`}>
              {a.vvl}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export const ObjectNode = memo(function ObjectNode({ data }: NodeProps<Node<ObjectNodeData>>) {
  return (
    <div className="stc-node" role="group" aria-label={`Object ${data.name}`}>
      <Anchors />
      <div className="stc-node-header" title={data.id}>
        {data.name}
      </div>
      {data.attributes && <AttrList rows={data.attributes} />}
    </div>
  );
});
