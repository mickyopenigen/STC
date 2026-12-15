import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Background, Controls, ReactFlow, type ColorMode, type Edge, type Node, type NodeChange, type ReactFlowInstance } from '@xyflow/react';
import type { Diagnostic } from '@stc/core';
import type { ModelOp } from '@stc/schema';
import { addObject, connect, removeAttribute, removeObject } from '../edit/ops.js';
import type { HostPort, StateMessage } from '../protocol.js';
import { buildGraph, GRID, pickDiagram, VIEW_LAYERS, type ViewLayer } from '../view/graph.js';
import { autoLayoutOps, moveOps } from '../view/layout.js';
import { CanvasEnvContext, SelectContext, type CanvasEnv, type Selection } from './context.js';
import { PropertiesPanel } from './PropertiesPanel.js';
import { CrowsFootEdge, CrowsFootMarkers } from './CrowsFootEdge.js';
import { GhostNode } from './GhostNode.js';
import { Landscape } from './Landscape.js';
import { ObjectNode } from './ObjectNode.js';
import { TableNode } from './TableNode.js';
import { VvlManager } from './VvlManager.js';

const nodeTypes = { object: ObjectNode, ghost: GhostNode, table: TableNode };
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
  /** Changes (from 0) each time the host asks for the landscape view. */
  landscapeRequest?: number;
}

function AddObjectForm({ onAdd }: { onAdd(name: string): void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="stc-inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onAdd(name.trim());
        setName('');
      }}
    >
      <input aria-label="New object name" placeholder="Object name" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit">Add object</button>
    </form>
  );
}

const SHORTCUTS ='Shortcuts on a selected object: A adds an attribute, F2 renames, Delete removes. / or Ctrl+F searches.';

/**
 * Renders host state for one layer and turns user actions into op batches for the host. Holds no model
 * state and applies nothing (ARCHITECTURE §9): selection, viewport and an in-progress drag are view state.
 * Physical (D23) and ghost nodes are never draggable-for-edit, connectable or deletable, and no handler here
 * builds an op for them: shortcuts act only on this model's objects on the conceptual and logical layers.
 */
export function Canvas({ state, layer, onLayerChange, host, rejected, landscapeRequest }: CanvasProps) {
  const colorMode = useColorMode();
  const doc = state?.doc ?? null;
  const [diagramId, setDiagramId] = useState<string>();
  const [mode, setMode] = useState<'diagram' | 'landscape'>('diagram');
  const [showVvls, setShowVvls] = useState(false);
  // What the properties panel shows; the highlighted node is the selected object or the selected attribute's object.
  const [selection, select] = useState<Selection>(null);
  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [flow, setFlow] = useState<ReactFlowInstance | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (landscapeRequest) setMode('landscape');
  }, [landscapeRequest]);

  // Fresh host state supersedes the optimistic position of a dropped node.
  useEffect(() => setDrag(null), [state]);

  const registry = state?.registry;
  const ghosts = state?.ghosts;
  const diagram = doc ? pickDiagram(doc, diagramId) : undefined;
  const graph = useMemo(
    () =>
      doc
        ? buildGraph(doc, layer, { ...(diagram ? { diagramId: diagram.id } : {}), ...(registry ? { registry } : {}), ...(ghosts ? { ghosts } : {}) })
        : null,
    [doc, layer, diagram, registry, ghosts],
  );
  const editable = doc !== null && layer !== 'physical';
  // Moving a ghost only changes this model's diagram, so ghosts drag like local objects.
  const canLayout = editable && diagram !== undefined;
  const selectedAttr = selection?.kind === 'attribute' ? selection.id : undefined;
  const selected = useMemo(
    () => (selectedAttr ? (doc?.objects.find((o) => o.attributes.some((a) => a.id === selectedAttr))?.id ?? null) : selection?.kind === 'object' ? selection.id : null),
    [doc, selection, selectedAttr],
  );
  const nodes = useMemo<Node[]>(
    () =>
      (graph?.nodes ?? []).map((n) => ({
        ...n,
        ...(drag?.id === n.id ? { position: drag.position } : {}),
        ...(selectedAttr && n.id === selected ? { data: { ...n.data, selectedAttr } } : {}),
        draggable: canLayout && n.type !== 'table',
        connectable: editable && n.type === 'object',
        deletable: false,
        selectable: true,
        selected: n.id === selected,
      })),
    [graph, drag, canLayout, editable, selected, selectedAttr],
  );
  const edges = useMemo<Edge[]>(
    () =>
      (graph?.edges ?? []).map((e) => ({
        ...e,
        deletable: false,
        reconnectable: false,
        selectable: true,
        selected: selection?.kind === 'relationship' && selection.id === e.id,
      })),
    [graph, selection],
  );
  const env = useMemo<CanvasEnv | null>(() => (doc ? { doc, host, ...(registry ? { registry } : {}) } : null), [doc, host, registry]);

  if (!state) return <div className="stc-canvas stc-empty">Waiting for the model…</div>;
  const errors = state.diagnostics.filter((d) => d.severity === 'error');
  const emit = (ops: ModelOp[]) => host.post({ type: 'ops', baseVersion: state.version, ops });
  // Ghost (qualified) and physical ids never match: only this model's objects can be edited.
  const localObject = (id: string | null | undefined) => (editable && id ? doc!.objects.find((o) => o.id === id) : undefined);
  const renamingObject = localObject(renaming);

  const onNodesChange = (changes: Iterable<NodeChange>) => {
    for (const c of changes) {
      if (c.type === 'position' && c.position) setDrag({ id: c.id, position: c.position });
      if (c.type === 'select') select((s) => (c.selected ? { kind: 'object', id: c.id } : s?.kind === 'object' && s.id === c.id ? null : s));
    }
  };

  const jump = () => {
    const q = query.trim().toLowerCase();
    const all = graph?.nodes ?? [];
    const hit = q ? (all.find((n) => n.data.name.toLowerCase() === q) ?? all.find((n) => n.data.name.toLowerCase().includes(q) || n.id.includes(q))) : undefined;
    if (!hit) return setNotice(q ? `No object matches "${query.trim()}".` : '');
    setNotice(`Showing ${hit.data.name}.`);
    select({ kind: 'object', id: hit.id });
    void flow?.fitView({ nodes: [{ id: hit.id }], maxZoom: 1, duration: 200 });
    document.querySelector<HTMLElement>(`.react-flow__node[data-id="${hit.id}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select, .stc-panel')) return;
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
      e.preventDefault();
      searchRef.current?.focus();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const obj = localObject(target.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? selected);
    if (!obj) return;
    const attr = target.closest<HTMLElement>('[data-attr]')?.dataset.attr;
    if ((e.key === 'Delete' || e.key === 'Backspace') && attr) emit(removeAttribute(attr));
    else if (e.key === 'Delete' || e.key === 'Backspace') emit(removeObject(doc!, obj.id));
    else if (e.key === 'F2') setRenaming(obj.id);
    else if (e.key.toLowerCase() === 'a' && layer === 'logical') emit([{ op: 'addAttribute', objectId: obj.id, name: 'New attribute', logicalType: 'string' }]);
    else return;
    e.preventDefault();
  };

  return (
    <div className={`stc-canvas stc-layer-${layer}`} onKeyDown={onKeyDown}>
      <div className="stc-toolbar">
        <LayerToggle value={layer} onChange={onLayerChange} />
        <button type="button" aria-pressed={mode === 'landscape'} onClick={() => setMode(mode === 'landscape' ? 'diagram' : 'landscape')}>
          Landscape
        </button>
        {doc && doc.diagrams.length > 0 && (
          <label>
            Diagram{' '}
            <select value={diagram?.id} onChange={(e) => setDiagramId(e.target.value)}>
              {doc.diagrams.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {doc && (
          <button
            type="button"
            disabled={!canLayout || mode !== 'diagram'}
            title={diagram ? 'Arrange this diagram automatically' : 'This model has no diagram to save a layout in'}
            onClick={() => graph && diagram && emit(autoLayoutOps(diagram.id, diagram.nodes, graph))}
          >
            Auto-layout
          </button>
        )}
        {doc && (
          <button type="button" aria-pressed={showVvls} onClick={() => setShowVvls(!showVvls)}>
            Valid value lists
          </button>
        )}
        {doc && (
          <input
            ref={searchRef}
            type="search"
            aria-label="Search objects"
            aria-keyshortcuts="/ Control+F"
            placeholder="Search objects (/)"
            list="stc-search-list"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && jump()}
          />
        )}
        <datalist id="stc-search-list">
          {graph?.nodes.map((n) => <option key={n.id} value={n.data.name} />)}
        </datalist>
        {editable && mode === 'diagram' && <AddObjectForm onAdd={(name) => emit(addObject(name, layer))} />}
        {doc && <span className="stc-title">{doc.model.name}</span>}
        <span aria-live="polite" className="stc-notice">
          {notice}
        </span>
      </div>
      {renamingObject && (
        <form
          className="stc-inline-form stc-rename"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
            if (name && name !== renamingObject.name) emit([{ op: 'updateObject', id: renamingObject.id, set: { name } }]);
            setRenaming(null);
          }}
        >
          <label>
            Rename {renamingObject.name}{' '}
            <input name="name" defaultValue={renamingObject.name} autoFocus onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
          </label>
          <button type="submit">Rename</button>
          <button type="button" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </form>
      )}
      {!doc && <DiagnosticsBanner title="The model cannot be shown until these problems are fixed." diagnostics={state.diagnostics} />}
      {doc && errors.length > 0 && <DiagnosticsBanner title="The model has validation errors." diagnostics={errors} />}
      {rejected && rejected.length > 0 && <DiagnosticsBanner title="The last change was rejected." diagnostics={rejected} />}
      {doc && mode === 'diagram' && layer === 'physical' && state.physicalStale && (
        <div className="stc-banner stc-banner-warn" role="status">
          The physical layer is out of date with the logical model. Run <strong>STC: Physicalize</strong> to regenerate it.
        </div>
      )}
      <div className="stc-body">
        {mode === 'landscape' &&
          (registry ? (
            <Landscape registry={registry} {...(doc ? { doc } : {})} {...(ghosts ? { ghosts } : {})} {...(colorMode ? { colorMode } : {})} />
          ) : (
            <div className="stc-empty">No registry was found for this workspace, so there is no landscape to show.</div>
          ))}
        {mode === 'diagram' && env && (
          <CanvasEnvContext.Provider value={env}>
            <SelectContext.Provider value={select}>
            <CrowsFootMarkers />
            {nodes.length === 0 && <div className="stc-empty">No {LAYER_LABEL[layer].toLowerCase()} elements in this model.</div>}
            <div className="stc-flow" aria-describedby="stc-shortcuts">
              <p id="stc-shortcuts" className="stc-sr-only">
                {SHORTCUTS}
              </p>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                forceColorMode={colorMode}
                onInit={setFlow}
                onNodesChange={onNodesChange}
                onNodeDragStop={(_, node) => {
                  const ops = graph && diagram ? moveOps(diagram.id, diagram.nodes, graph, node.id, node.position) : null;
                  if (ops) emit(ops);
                  else setDrag(null);
                }}
                nodesDraggable={canLayout}
                nodesConnectable={editable}
                onConnect={(c) => emit(connect(doc!, c.source, c.target))}
                onNodeClick={(_e, n) => n.type === 'object' && select({ kind: 'object', id: n.id })}
                onEdgeClick={(_e, ed) => editable && doc!.relationships.some((r) => r.id === ed.id) && select({ kind: 'relationship', id: ed.id })}
                onPaneClick={() => select(null)}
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
            </SelectContext.Provider>
          </CanvasEnvContext.Provider>
        )}
        {doc && editable && mode === 'diagram' && <PropertiesPanel doc={doc} selection={selection} select={select} emit={emit} />}
        {doc && showVvls && <VvlManager doc={doc} editable emit={emit} goTo={(location) => host.post({ type: 'goToSource', location })} />}
      </div>
    </div>
  );
}

