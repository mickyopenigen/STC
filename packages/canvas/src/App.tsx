import { useEffect, useState } from 'react';
import type { Diagnostic } from '@stc/core';
import { Canvas } from './components/Canvas.js';
import type { HostPort, HostToCanvas, StateMessage } from './protocol.js';
import type { ViewLayer } from './view/graph.js';

export interface AppProps {
  host: HostPort;
  /** Registers a listener for host messages; returns an unsubscribe. */
  subscribe(listener: (message: HostToCanvas) => void): () => void;
  initialLayer?: ViewLayer;
}

/** Webview root: keeps the latest host state and view-only state (layer), posts `ready` once listening. */
export function App({ host, subscribe, initialLayer = 'logical' }: AppProps) {
  const [state, setState] = useState<StateMessage | null>(null);
  const [rejected, setRejected] = useState<Diagnostic[]>([]);
  const [layer, setLayer] = useState<ViewLayer>(initialLayer);
  const [landscapeRequest, setLandscapeRequest] = useState(0);

  useEffect(() => {
    const off = subscribe((m) => {
      if (m.type === 'state') {
        setState(m);
        setRejected([]);
      } else if (m.type === 'show') setLandscapeRequest((n) => n + 1);
      else setRejected(m.diagnostics);
    });
    host.post({ type: 'ready' });
    return off;
  }, [host, subscribe]);

  return <Canvas state={state} layer={layer} onLayerChange={setLayer} host={host} rejected={rejected} landscapeRequest={landscapeRequest} />;
}
