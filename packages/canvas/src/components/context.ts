import { createContext, useContext } from 'react';
import type { ModelDoc, ModelOpBatch, RegistryDoc } from '@stc/schema';
import type { HostPort } from '../protocol.js';
import type { GuideTopic } from '../view/guide.js';

/** Read-only model state plus the host port, for nodes that need more than their own data. */
export interface CanvasEnv {
  doc: ModelDoc;
  registry?: RegistryDoc;
  host: HostPort;
}

export const CanvasEnvContext = createContext<CanvasEnv | null>(null);

/** What the properties panel shows. View state only. */
/** `via`: the object whose panel linked here, for the way back. */
export type Selection = { kind: 'object' | 'attribute' | 'relationship'; id: string; via?: string } | null;

/** The canvas's selection: one thing, or several objects picked with Shift (#309; always two or more, in the order picked). */
export type CanvasSelection = Selection | { kind: 'objects'; ids: readonly string[] };
export const selectObjects = (ids: readonly string[]): CanvasSelection => (ids.length > 1 ? { kind: 'objects', ids } : ids[0] ? { kind: 'object', id: ids[0] } : null);

/** Stable selection setter for nodes, kept apart from CanvasEnv so selecting does not re-render every node. `focus` also opens the properties panel and moves focus into it. */
export const SelectContext = createContext<(s: Selection, how?: 'focus') => void>(() => {});

/** Selects a node (e.g. the table an FK tag references) and centres it. Stable, like SelectContext. */
export const RevealContext = createContext<(nodeId: string) => void>(() => {});

/** Shows an object that is off this diagram (a relationship stub's far end): switches to a diagram that has it. Stable. */
export const ShowObjectContext = createContext<(objectId: string) => void>(() => {});

/** Edits made on a box itself (#308). Stable, like SelectContext. */
export interface BoxEdits {
  /** Opens, or closes, the row for a new attribute at the bottom of a box; `refocus` puts the focus back on the box. */
  openRow(objectId: string): void;
  closeRow(objectId: string, refocus: boolean): void;
  /** Posts new attributes; false when the host refused them. */
  add(ops: ModelOpBatch): Promise<boolean>;
  /** Moves an attribute to `index` in its object; out of range only says that it is already first or last. */
  move(attributeId: string, index: number): void;
}
export const BoxEditsContext = createContext<BoxEdits>({ openRow() {}, closeRow() {}, add: async () => false, move() {} });

/** Opens the VVL panel at a vvlRef (local id or `<modelId>:<vvlId>`). Stable, like SelectContext. */
export const ShowVvlContext = createContext<(vvlRef: string) => void>(() => {});

/** Opens the user guide at a topic; undefined when the host cannot, and then no link shows. */
export const GuideContext = createContext<((topic: GuideTopic) => void) | undefined>(undefined);

export function useCanvasEnv(): CanvasEnv {
  const env = useContext(CanvasEnvContext);
  if (!env) throw new Error('useCanvasEnv outside <Canvas>');
  return env;
}
