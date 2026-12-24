import { memo, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Handle, Position, useInternalNode, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import type { AttrRow, ObjectNodeData, Stub } from '../view/graph.js';
import { AddAttributeForm } from './AddAttributeForm.js';
import { BoxEditsContext, SelectContext, ShowObjectContext, ShowVvlContext } from './context.js';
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

/** Pixels the pointer travels before a press on a row becomes a drag. */
const DRAG_START = 4;

/**
 * Attribute rows. With `onSelect` each row is a button that selects that attribute (local objects only), and with
 * `onVvl` its VVL pill is a button beside it (not inside: buttons do not nest) that opens the VVL panel. With `onMove`
 * a row can be dragged, or moved with Alt+Up and Alt+Down, to another place in the list (#308).
 */
export function AttrList({
  rows,
  selectedId,
  onSelect,
  onVvl,
  onMove,
  connectable = false,
}: {
  rows: readonly AttrRow[];
  selectedId?: string;
  onSelect?(id: string): void;
  onVvl?(vvlRef: string): void;
  onMove?(id: string, index: number): void;
  connectable?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const press = useRef<{ id: string; y: number } | null>(null);
  // The row being dragged, and the row it would land before (rows.length: after the last).
  const [drag, setDrag] = useState<{ id: string; slot: number } | null>(null);
  const endDrag = () => {
    press.current = null;
    setDrag(null);
  };
  const slotAt = (y: number) => {
    const slot = [...list.current!.children].findIndex((li) => {
      const r = li.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return slot < 0 ? rows.length : slot;
  };
  const dropClass = (i: number) => (drag?.slot === i ? 'stc-drop-before' : drag?.slot === rows.length && i === rows.length - 1 ? 'stc-drop-after' : undefined);
  const moveProps = (a: AttrRow, i: number) => ({
    'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      press.current = { id: a.id, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      if (press.current && (drag || Math.abs(e.clientY - press.current.y) >= DRAG_START)) setDrag({ id: a.id, slot: slotAt(e.clientY) });
    },
    onPointerUp: () => {
      // The index counts without the moved row itself.
      if (drag) onMove!(a.id, drag.slot > i ? drag.slot - 1 : drag.slot);
      endDrag();
    },
    onLostPointerCapture: endDrag,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      const step = e.altKey && (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0);
      if (step) onMove!(a.id, i + step);
      else if (drag && e.key === 'Escape') endDrag();
      else return;
      e.preventDefault();
      e.stopPropagation(); // React Flow moves the whole box on arrow keys
    },
  });
  return (
    <ul className="stc-rows" ref={list}>
      {rows.map((a, i) => {
        // Key rows are emphasised in focus mode (theme.css).
        const cls = `stc-row${a.key || a.fk ? ' stc-row-iskey' : ''}${onMove ? ' nodrag' : ''}${drag?.id === a.id ? ' stc-row-dragged' : ''}`;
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
          <li key={a.id} className={dropClass(i)}>
            <button
              type="button"
              className={cls}
              title={a.name}
              data-attr={a.id}
              aria-pressed={selectedId === a.id}
              {...(onMove ? moveProps(a, i) : {})}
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

/** The row for a new attribute. Its own component, so only an open row follows React Flow's measuring: a box is hidden, and cannot take the focus, until it is measured. */
function AddRow({ id, name }: { id: string; name: string }) {
  const box = useContext(BoxEditsContext);
  const ready = useInternalNode(id)?.measured.width !== undefined;
  return <AddAttributeForm objectId={id} emit={box.add} row={{ objectName: name, ready, onClose: (refocus) => box.closeRow(id, refocus) }} />;
}

export const ObjectNode = memo(function ObjectNode({ id, data, isConnectable }: NodeProps<Node<ObjectNodeData>>) {
  const select = useContext(SelectContext);
  const showVvl = useContext(ShowVvlContext);
  const box = useContext(BoxEditsContext);
  // Canvas hands the selected box back with its size, so React Flow does not see that its rows (and their handles) changed places.
  const updateInternals = useUpdateNodeInternals();
  const order = data.attributes?.map((a) => `${a.id}${a.key ? '*' : ''}`).join();
  const drawn = useRef(order);
  useEffect(() => {
    if (drawn.current !== order) updateInternals(id);
    drawn.current = order;
  }, [id, order, updateInternals]);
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
          onSelect={(id) => select({ kind: 'attribute', id })}
          onVvl={showVvl}
          {...(isConnectable ? { onMove: box.move } : {})}
          connectable={isConnectable}
        />
      )}
      {data.attributes &&
        isConnectable &&
        (data.adding ? (
          <AddRow id={data.id} name={data.name} />
        ) : (
          <button
            type="button"
            className="stc-node-add"
            aria-label={`Add attribute to ${data.name}`}
            onClick={(e) => {
              e.stopPropagation(); // not a click on the object
              box.openRow(data.id);
            }}
          >
            + Add attribute
          </button>
        ))}
      <Stubs stubs={data.stubs} />
    </div>
  );
});
