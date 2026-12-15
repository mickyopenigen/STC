import { createContext, useContext } from 'react';
import type { ModelDoc, RegistryDoc } from '@stc/schema';
import type { HostPort } from '../protocol.js';

/** Read-only model state plus the host port, for nodes that need more than their own data. */
export interface CanvasEnv {
  doc: ModelDoc;
  registry?: RegistryDoc;
  host: HostPort;
}

export const CanvasEnvContext = createContext<CanvasEnv | null>(null);

/** What the properties panel shows. View state only. */
export type Selection = { kind: 'object' | 'attribute' | 'relationship'; id: string } | null;

/** Stable selection setter for nodes, kept apart from CanvasEnv so selecting does not re-render every node. */
export const SelectContext = createContext<(s: Selection) => void>(() => {});

export function useCanvasEnv(): CanvasEnv {
  const env = useContext(CanvasEnvContext);
  if (!env) throw new Error('useCanvasEnv outside <Canvas>');
  return env;
}
