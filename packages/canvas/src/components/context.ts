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

export function useCanvasEnv(): CanvasEnv {
  const env = useContext(CanvasEnvContext);
  if (!env) throw new Error('useCanvasEnv outside <Canvas>');
  return env;
}
