import { memo, useContext } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { AttrRow, ObjectNodeData } from '../view/graph.js';
import { SelectContext } from './context.js';
import type { ProblemCounts } from '../view/problems.js';
import { ProblemBadge } from './Problems.js';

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

/** Edge anchor points. Connectable ones are visible: drag from an object's right handle to another's left to relate them. */
export function Anchors({ connectable = false }: { connectable?: boolean }) {
  const cls = connectable ? 'stc-handle' : 'stc-anchor';
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={connectable} className={cls} />
      <Handle type="source" position={Position.Right} isConnectable={connectable} className={cls} />
    </>
  );
}

/** Per-row connect handles, shown on hover: drag from any row (it becomes the FK), drop onto a key row. */
export function RowHandles({ id, isKey }: { id: string; isKey: boolean }) {
  return (
    <>
      {isKey && <Handle type="target" position={Position.Left} id={id} isConnectable className="stc-handle stc-row-handle" />}
      <Handle type="source" position={Position.Right} id={id} isConnectable className="stc-handle stc-row-handle" />
    </>
  );
}

/** Attribute rows. With `onSelect` each row is a button that selects that attribute (local objects only). */
export function AttrList({
  rows,
  selectedId,
  onSelect,
  connectable = false,
}: {
  rows: readonly AttrRow[];
  selectedId?: string;
  onSelect?(id: string): void;
  connectable?: boolean;
}) {
  return (
    <ul className="stc-rows">
      {rows.map((a) => {
        // Key rows are emphasised in focus mode (theme.css).
        const cls = a.key || a.businessKey ? 'stc-row stc-row-iskey' : 'stc-row';
        const cells = (
          <>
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
          </>
        );
        return onSelect ? (
          <li key={a.id}>
            <button
              type="button"
              className={cls}
              title={a.id}
              data-attr={a.id}
              aria-pressed={selectedId === a.id}
              onClick={(e) => {
                e.stopPropagation(); // keep the node click from selecting the object instead
                onSelect(a.id);
              }}
            >
              {cells}
            </button>
            {connectable && <RowHandles id={a.id} isKey={!!(a.key || a.businessKey)} />}
          </li>
        ) : (
          <li key={a.id} className={cls} title={a.id}>
            {cells}
          </li>
        );
      })}
    </ul>
  );
}

export const ObjectNode = memo(function ObjectNode({ data, isConnectable }: NodeProps<Node<ObjectNodeData>>) {
  const select = useContext(SelectContext);
  return (
    <div className="stc-node" role="group" aria-label={`Object ${data.name}`}>
      <Anchors connectable={isConnectable} />
      <div className="stc-node-bar">
        <button type="button" className="stc-node-header" title={data.id} onClick={() => select({ kind: 'object', id: data.id })}>
          {data.name}
          <ProblemBadge counts={data.problems as ProblemCounts | undefined} />
        </button>
        <button type="button" className="stc-node-props" aria-label={`Properties of ${data.name}`} title="Properties (double-click or Enter)" onClick={() => select({ kind: 'object', id: data.id }, true)}>
          <span aria-hidden="true">⋯</span>
        </button>
      </div>
      {data.attributes && (
        <AttrList
          rows={data.attributes}
          {...(data.selectedAttr ? { selectedId: data.selectedAttr } : {})}
          onSelect={(id) => select({ kind: 'attribute', id })}
          connectable={isConnectable}
        />
      )}
    </div>
  );
});
