// Floating container for the properties editor, anchored beside one diagram node. View state only.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInternalNode, useViewport } from '@xyflow/react';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 8;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/** Top-left for a w x h popover beside `node` (screen rect) inside a box: right, left, below, then above. */
export function placePopover(node: Rect, w: number, h: number, box: { w: number; h: number }): { left: number; top: number } {
  const top = clamp(node.y, GAP, box.h - h - GAP);
  if (node.x + node.w + GAP + w <= box.w - GAP) return { left: node.x + node.w + GAP, top };
  if (node.x - GAP - w >= GAP) return { left: node.x - GAP - w, top };
  const left = clamp(node.x, GAP, box.w - w - GAP);
  if (node.y + node.h + GAP + h <= box.h - GAP) return { left, top: node.y + node.h + GAP };
  if (node.y - GAP - h >= GAP) return { left, top: node.y - GAP - h };
  // shortcut: no side has room (the node fills the view), so the popover may cover it; zooming out separates them.
  return { left: node.x + node.w / 2 < box.w / 2 ? box.w - w - GAP : GAP, top };
}

/** Rendered as a child of <ReactFlow>, so it can read the anchor node and viewport from the flow store. */
export function PropertiesPopover({ anchor, onClose, children }: { anchor: string; onClose(): void; children: ReactNode }) {
  const node = useInternalNode(anchor);
  const { x: tx, y: ty, zoom } = useViewport();
  const ref = useRef<HTMLDivElement>(null);
  // The popover's own size and its container's (the flow), measured after each render.
  const [size, setSize] = useState({ w: 0, h: 0, boxW: 0, boxH: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const next = { w: el.offsetWidth, h: el.offsetHeight, boxW: el.parentElement?.clientWidth ?? 0, boxH: el.parentElement?.clientHeight ?? 0 };
    if (JSON.stringify(next) !== JSON.stringify(size)) setSize(next);
  });
  // Focus moves in on open; Canvas returns it to the node on Escape.
  useEffect(() => ref.current?.focus(), []);

  const p = node?.internals.positionAbsolute ?? { x: 0, y: 0 };
  const rect = { x: p.x * zoom + tx, y: p.y * zoom + ty, w: (node?.measured.width ?? 0) * zoom, h: (node?.measured.height ?? 0) * zoom };
  const { left, top } = placePopover(rect, size.w, size.h, { w: size.boxW, h: size.boxH });
  return (
    <div ref={ref} className="stc-popover nowheel nopan nodrag" role="dialog" aria-label="Properties" tabIndex={-1} style={{ left, top }}>
      <button type="button" className="stc-link stc-popover-close" aria-label="Close properties" onClick={onClose}>
        Close
      </button>
      {children}
    </div>
  );
}
