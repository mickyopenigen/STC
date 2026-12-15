import { isHostToCanvas, type HostToCanvas } from './protocol.js';

/** Listens for host messages posted to this window (VS Code webviews deliver them as `message` events). */
export function subscribeWindow(listener: (message: HostToCanvas) => void): () => void {
  const onMessage = (e: MessageEvent) => {
    if (isHostToCanvas(e.data)) listener(e.data);
  };
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}
