import { memo, useContext } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { AttrRow, ObjectNodeData, Stub } from '../view/graph.js';
import { AddAttributeContext, SelectContext, ShowObjectContext, ShowVvlContext } from './context.js';
import type { ProblemCounts } from '../view/problems.js';
import { ProblemBadge } from './Problems.js';

/** One shape per kind, so colour is not needed to tell them apart: a solid key, a ringed 1 (unique), an arrow to another table. */
const KEY_SHAPES = {
  primary: (
    <>
      <circle cx="4.5" cy="8" r="4" fill="currentColor" />
      <path d="M8 8H16M11.5 8v4M14.8 8v3" fill="none" stroke="currentColor" strokeWidth="2.2" />
    </>
  ),
  alternate: (
    <>
      <circle cx="8" cy="8" r="6.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6 6.2L8.4 4.6V11.6" fill="none" stroke="currentColor" strokeWidth="1.7" />
    </>
  ),
  foreign: <path d="M1 8H14M9 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" />,
} as const;

export function KeyIcon({ kind }: { kind: keyof typeof KEY_SHAPES }) {
  const label = `${kind} key`;
  return (
    <svg className={`stc-key stc-key-${kind}`} viewBox="0 0 16 16" width="12" height="12" role="img" aria-label={label}>
      <title>{label}</title>
      {KEY_SHAPES[kind]}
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

/** Relationships to objects off this diagram, as short stubs out of the node's right side; a click shows the other object. */
export function Stubs({ stubs }: { stubs: readonly Stub[] | undefined }) {
  const show = useContext(ShowObjectContext);
  if (!stubs) return null;
  return (
    <ul className="stc-stubs" aria-label="Linked objects not on this diagram">
      {stubs.map((s) => (
        <li key={s.relationship}>
          <button type="button" className="stc-stub nodrag" title={`${s.name} is linked to this but not on this diagram. Show it.`} onClick={() => show(s.other)}>
            {s.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

const SHOWN_CODES = 10;
/** The VVL pill's tooltip: its codes, cut after SHOWN_CODES. */
export function vvlTitle(a: AttrRow): string {
  if (!a.vvlCodes) return `Allowed values: ${a.vvl} (list not found)`;
  const more = a.vvlCodes.length - SHOWN_CODES;
  const codes = a.vvlCodes.slice(0, SHOWN_CODES).join(', ') || 'none yet';
  return `Allowed values (${a.vvl}): ${codes}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * Attribute rows. With `onSelect` each row is a button that selects that attribute (local objects only), and with
 * `onVvl` its VVL pill is a button beside it (not inside: buttons do not nest) that opens the VVL panel.
 */
export function AttrList({
  rows,
  selectedId,
  onSelect,
  onVvl,
  connectable = false,
}: {
  rows: readonly AttrRow[];
  selectedId?: string;
  onSelect?(id: string): void;
  onVvl?(vvlRef: string): void;
  connectable?: boolean;
}) {
  return (
    <ul className="stc-rows">
      {rows.map((a) => {
        // Key rows are emphasised in focus mode (theme.css).
        const cls = a.key || a.fk ? 'stc-row stc-row-iskey' : 'stc-row';
        const cells = (
          <>
            <span className="stc-row-key">
              {a.key && <KeyIcon kind={a.key} />}
              {a.fk && <KeyIcon kind="foreign" />}
            </span>
            <span className="stc-row-name">
              {a.name}
              {!a.nullable && <span aria-label="required"> *</span>}
            </span>
            <span className="stc-row-type">{a.type}</span>
            {a.vvl !== undefined && !(onSelect && onVvl) && (
              <span className="stc-badge" title={vvlTitle(a)}>
                {a.vvl}
              </span>
            )}
          </>
        );
        const pill = onSelect && onVvl && a.vvlRef !== undefined && (
          <button
            type="button"
            className="stc-badge stc-vvl-pill"
            title={vvlTitle(a)}
            aria-label={`Allowed values of ${a.name}: ${a.vvl}`}
            onClick={(e) => {
              e.stopPropagation(); // not a click on the object
              onVvl(a.vvlRef!);
            }}
          >
            {a.vvl}
          </button>
        );
        return onSelect ? (
          <li key={a.id}>
            <button
              type="button"
              className={cls}
              title={a.name}
              data-attr={a.id}
              aria-pressed={selectedId === a.id}
              onClick={(e) => {
                e.stopPropagation(); // keep the node click from selecting the object instead
                onSelect(a.id);
              }}
            >
              {cells}
            </button>
            {pill}
            {connectable && <RowHandles id={a.id} isKey={!!a.key} />}
          </li>
        ) : (
          <li key={a.id} className={cls} title={a.name}>
            {cells}
          </li>
        );
      })}
    </ul>
  );
}

export const ObjectNode = memo(function ObjectNode({ data, isConnectable }: NodeProps<Node<ObjectNodeData>>) {
  const select = useContext(SelectContext);
  const showVvl = useContext(ShowVvlContext);
  const addAttribute = useContext(AddAttributeContext);
  return (
    <div className="stc-node" role="group" aria-label={`Object ${data.name}`}>
      <Anchors connectable={isConnectable} />
      <div className="stc-node-bar">
        <button type="button" className="stc-node-header" title={data.name} onClick={() => select({ kind: 'object', id: data.id })}>
          {data.name}
          <ProblemBadge counts={data.problems as ProblemCounts | undefined} />
        </button>
        <button type="button" className="stc-node-props" aria-label={`Properties of ${data.name}`} title="Properties (Enter)" onClick={() => select({ kind: 'object', id: data.id }, 'focus')}>
          <span aria-hidden="true">⋯</span>
        </button>
      </div>
      {data.attributes && (
        <AttrList
          rows={data.attributes}
          {...(data.selectedAttr ? { selectedId: data.selectedAttr } : {})}
          onSelect={(id) => select({ kind: 'attribute', id }, 'open')}
          onVvl={showVvl}
          connectable={isConnectable}
        />
      )}
      {data.attributes && isConnectable && (
        <button
          type="button"
          className="stc-node-add"
          aria-label={`Add attribute to ${data.name}`}
          onClick={(e) => {
            e.stopPropagation(); // not a click on the object
            addAttribute(data.id);
          }}
        >
          + Add attribute
        </button>
      )}
      <Stubs stubs={data.stubs} />
    </div>
  );
});
