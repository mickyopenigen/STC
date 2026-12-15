import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, ReactFlow, type ColorMode, type Edge, type Node } from '@xyflow/react';
import type { Diagnostic } from '@stc/core';
import type { HostPort, StateMessage } from '../protocol.js';
import { buildGraph, GRID, VIEW_LAYERS, type ViewLayer } from '../view/graph.js';
import { CanvasEnvContext, type CanvasEnv } from './context.js';
import { CrowsFootEdge, CrowsFootMarkers } from './CrowsFootEdge.js';
import { ObjectNode } from './ObjectNode.js';
import { TableNode } from './TableNode.js';

const nodeTypes = { object: ObjectNode, table: TableNode };
const edgeTypes = { crowsfoot: CrowsFootEdge };

const LAYER_LABEL: Record<ViewLayer, string> = { conceptual: 'Conceptual', logical: 'Logical', physical: 'Physical' };

export function LayerToggle({ value, onChange }: { value: ViewLayer; onChange(layer: ViewLayer): void }) {
  return (
    <fieldset className="stc-layers">
      <legend className="stc-sr-only">Layer</legend>
      {VIEW_LAYERS.map((l) => (
        <label key={l} className={l === value ? 'stc-layer stc-layer-on' : 'stc-layer'}>
          <input type="radio" name="stc-layer" value={l} checked={l === value} onChange={() => onChange(l)} />
          {LAYER_LABEL[l]}
        </label>
      ))}
    </fieldset>
  );
}

export function DiagnosticsBanner({ title, diagnostics }: { title: string; diagnostics: readonly Diagnostic[] }) {
  return (
    <div className="stc-banner stc-banner-error" role="alert">
      <strong>{title}</strong>
      <ul>
        {diagnostics.map((d, i) => (
          <li key={i}>
            <code>{d.code}</code> {d.path && <code>{d.path}</code>} {d.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Follows VS Code's body theme class (vscode-light / -dark / -high-contrast[-light]); undefined (system) outside VS Code. */
function useColorMode(): ColorMode | undefined {
  const read = (): ColorMode | undefined => {
    const c = typeof document === 'undefined' ? undefined : document.body.classList;
    if (c?.contains('vscode-light') || c?.contains('vscode-high-contrast-light')) return 'light';
    if (c?.contains('vscode-dark') || c?.contains('vscode-high-contrast')) return 'dark';
    return undefined;
  };
  const [mode, setMode] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setMode(read()));
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return mode;
}

export interface CanvasProps {
  state: StateMessage | null;
  layer: ViewLayer;
  onLayerChange(layer: ViewLayer): void;
  host: HostPort;
  /** Diagnostics from the last rejected op batch, until the next state arrives. */
  rejected?: readonly Diagnostic[];
}

/**
 * Renders host state for one layer. Holds no model state and applies nothing (ARCHITECTURE §9).
 * Every layer is display-only here; physical stays that way for good (D23): its nodes are never
 * draggable, connectable or deletable, and nothing in the canvas builds ops for physical elements.
 */
export function Canvas({ state, layer, onLayerChange, host, rejected }: CanvasProps) {
  const colorMode = useColorMode();
  const doc = state?.doc ?? null;
  const graph = useMemo(() => (doc ? buildGraph(doc, layer, state?.registry ? { registry: state.registry } : {}) : null), [doc, layer, state?.registry]);
  const nodes = useMemo<Node[]>(
    () => (graph?.nodes ?? []).map((n) => ({ ...n, draggable: false, connectable: false, deletable: false, selectable: true })),
    [graph],
  );
  const edges = useMemo<Edge[]>(() => (graph?.edges ?? []).map((e) => ({ ...e, deletable: false, reconnectable: false, selectable: true })), [graph]);
  const env = useMemo<CanvasEnv | null>(() => (doc ? { doc, host, ...(state?.registry ? { registry: state.registry } : {}) } : null), [doc, host, state?.registry]);

  if (!state) return <div className="stc-canvas stc-empty">Waiting for the model…</div>;
  const errors = state.diagnostics.filter((d) => d.severity === 'error');

  return (
    <div className={`stc-canvas stc-layer-${layer}`}>
      <div className="stc-toolbar">
        <LayerToggle value={layer} onChange={onLayerChange} />
        {doc && <span className="stc-title">{doc.model.name}</span>}
      </div>
      {!doc && <DiagnosticsBanner title="The model cannot be shown until these problems are fixed." diagnostics={state.diagnostics} />}
      {doc && errors.length > 0 && <DiagnosticsBanner title="The model has validation errors." diagnostics={errors} />}
      {rejected && rejected.length > 0 && <DiagnosticsBanner title="The last change was rejected." diagnostics={rejected} />}
      {doc && layer === 'physical' && state.physicalStale && (
        <div className="stc-banner stc-banner-warn" role="status">
          The physical layer is out of date with the logical model. Run <strong>STC: Physicalize</strong> to regenerate it.
        </div>
      )}
      {env && (
        <CanvasEnvContext.Provider value={env}>
          <CrowsFootMarkers />
          {nodes.length === 0 && <div className="stc-empty">No {LAYER_LABEL[layer].toLowerCase()} elements in this model.</div>}
          <div className="stc-flow">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              forceColorMode={colorMode}
              nodesDraggable={false}
              nodesConnectable={false}
              edgesReconnectable={false}
              deleteKeyCode={null}
              snapToGrid
              snapGrid={[GRID, GRID]}
              fitView
              minZoom={0.1}
              onlyRenderVisibleElements
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={GRID} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        </CanvasEnvContext.Provider>
      )}
    </div>
  );
}
