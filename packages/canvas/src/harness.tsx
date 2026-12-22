// Standalone harness (`pnpm --filter @stc/canvas dev`): renders every example model with a fake host
// that logs what the canvas posts. Not part of the webview bundle.
import '@xyflow/react/dist/style.css';
import './theme.css';
import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ModelDoc, RegistryDoc } from '@stc/schema';
import { App } from './App.js';
import type { CanvasToHost, HostToCanvas } from './protocol.js';

const models = import.meta.glob<ModelDoc>('../../../examples/**/*.model.json', { eager: true, import: 'default' });
const registries = import.meta.glob<RegistryDoc>('../../../examples/**/registry.json', { eager: true, import: 'default' });
const registry = Object.values(registries)[0];

function Harness() {
  const paths = Object.keys(models).sort();
  const [path, setPath] = useState(paths[0]!);
  const [log, setLog] = useState<CanvasToHost[]>([]);
  const host = useMemo(() => ({ post: (m: CanvasToHost) => setLog((l) => [...l, m]) }), []);
  const subscribe = useMemo(
    () => (listener: (m: HostToCanvas) => void) => {
      listener({ type: 'state', version: 1, doc: models[path]!, diagnostics: [], physicalStale: false, ...(registry ? { registry } : {}) });
      return () => {};
    },
    [path],
  );
  return (
    <div className="stc-harness">
      <header>
        <select aria-label="Example model" value={path} onChange={(e) => setPath(e.target.value)}>
          {paths.map((p) => (
            <option key={p} value={p}>
              {p.replace('../../../', '')}
            </option>
          ))}
        </select>
        <output aria-label="Messages to host">{log.length ? JSON.stringify(log[log.length - 1]) : 'no messages'}</output>
      </header>
      <App key={path} host={host} subscribe={subscribe} openGuide={(topic) => host.post({ type: 'openGuide', topic })} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
