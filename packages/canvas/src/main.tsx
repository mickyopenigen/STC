// Webview entry for the VS Code host (packages/vscode). Bundled by vite to dist/webview/webview.{js,css}.
import '@xyflow/react/dist/style.css';
import './theme.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import type { CanvasToHost } from './protocol.js';
import { subscribeWindow } from './window.js';

declare function acquireVsCodeApi(): { postMessage(message: CanvasToHost): void };

const vscode = acquireVsCodeApi();
const host = { post: (m: CanvasToHost) => vscode.postMessage(m) };
createRoot(document.getElementById('root')!).render(<App host={host} subscribe={subscribeWindow} openGuide={(topic) => host.post({ type: 'openGuide', topic })} />);
