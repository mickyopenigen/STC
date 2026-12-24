import { useEffect, useState } from 'react';
import type { Diagnostic } from '@stc/core';
import { Canvas } from './components/Canvas.js';
import { GuideContext } from './components/context.js';
import type { HostPort, HostToCanvas, RenamedMessage, StateMessage } from './protocol.js';
import type { ViewLayer } from './view/graph.js';
import type { GuideTopic } from './view/guide.js';

export interface AppProps {
  host: HostPort;
  /** Registers a listener for host messages; returns an unsubscribe. */
  subscribe(listener: (message: HostToCanvas) => void): () => void;
  initialLayer?: ViewLayer;
  /** Opens the user guide at a topic (`guidePage` gives its page and heading). Without it the canvas shows no "Learn more" links. */
  openGuide?: (topic: GuideTopic) => void;
}

/** Webview root: keeps the latest host state and view-only state (layer), posts `ready` once listening. */
export function App({ host, subscribe, initialLayer = 'logical', openGuide }: AppProps) {
  const [state, setState] = useState<StateMessage | null>(null);
  const [rejected, setRejected] = useState<Diagnostic[]>([]);
  const [layer, setLayer] = useState<ViewLayer>(initialLayer);
  const [landscapeRequest, setLandscapeRequest] = useState(0);
  const [namesRequest, setNamesRequest] = useState(0);
  const [renamed, setRenamed] = useState<RenamedMessage | null>(null);

  useEffect(() => {
    const off = subscribe((m) => {
      if (m.type === 'state') {
        setState(m);
        setRejected([]);
      } else if (m.type === 'show') (m.view === 'names' ? setNamesRequest : setLandscapeRequest)((n) => n + 1);
      else if (m.type === 'renamed') setRenamed(m);
      else setRejected(m.diagnostics);
    });
    host.post({ type: 'ready' });
    return off;
  }, [host, subscribe]);

  return (
    <GuideContext.Provider value={openGuide}>
      <Canvas state={state} layer={layer} onLayerChange={setLayer} host={host} rejected={rejected} landscapeRequest={landscapeRequest} namesRequest={namesRequest} renamed={renamed} />
    </GuideContext.Provider>
  );
}
