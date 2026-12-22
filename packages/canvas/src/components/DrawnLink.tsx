import { useEffect, useRef } from 'react';
import type { ModelDoc, ModelOpBatch, Relationship } from '@stc/schema';
import { redrawReversed } from '../edit/ops.js';
import { objectName } from '../view/keys.js';
import { SwapButton } from './PropertiesPanel.js';
import { SentenceEditor } from './SentenceEditor.js';

/** Shown where a link was dropped (#210): its sentence and a swap. Escape or a press elsewhere closes it; the link stays. */
export function DrawnLink({ doc, rel, at, emit, onClose }: { doc: ModelDoc; rel: Relationship; at: { x: number; y: number }; emit(ops: ModelOpBatch): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close.current();
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
    const onPress = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close.current();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPress, true);
    };
  }, []);
  return (
    <div
      ref={box}
      className="stc-drawn-link"
      role="dialog"
      aria-label="New relationship"
      tabIndex={-1}
      // Kept inside the view: 300px wide, about 170px high.
      style={{ left: `max(0px, min(${at.x}px, 100% - 310px))`, top: `max(0px, min(${at.y}px, 100% - 180px))` }}
      // The canvas shortcuts (Delete, A, F2) act on the selected object, not on what has focus here.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <SentenceEditor rel={rel} from={objectName(doc, rel.from)} to={objectName(doc, rel.to)} emit={emit} />
      <SwapButton doc={doc} rel={rel} onSwap={() => emit(redrawReversed(rel))} />
    </div>
  );
}
