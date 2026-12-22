import { createContext, useContext } from 'react';
import type { ModelDoc, RegistryDoc } from '@stc/schema';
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

/** Stable selection setter for nodes, kept apart from CanvasEnv so selecting does not re-render every node. `how` also opens the properties panel, and `focus` moves focus into it. */
export const SelectContext = createContext<(s: Selection, how?: 'open' | 'focus') => void>(() => {});

/** Selects a node (e.g. the table an FK tag references) and centres it. Stable, like SelectContext. */
export const RevealContext = createContext<(nodeId: string) => void>(() => {});

/** Shows an object that is off this diagram (a relationship stub's far end): switches to a diagram that has it. Stable. */
export const ShowObjectContext = createContext<(objectId: string) => void>(() => {});

/** Adds an attribute to a local object and starts renaming it. Stable, like SelectContext. */
export const AddAttributeContext = createContext<(objectId: string) => void>(() => {});

/** Opens the VVL panel at a vvlRef (local id or `<modelId>:<vvlId>`). Stable, like SelectContext. */
export const ShowVvlContext = createContext<(vvlRef: string) => void>(() => {});

/** Opens the user guide at a topic; undefined when the host cannot, and then no link shows. */
export const GuideContext = createContext<((topic: GuideTopic) => void) | undefined>(undefined);

export function useCanvasEnv(): CanvasEnv {
  const env = useContext(CanvasEnvContext);
  if (!env) throw new Error('useCanvasEnv outside <Canvas>');
  return env;
}
