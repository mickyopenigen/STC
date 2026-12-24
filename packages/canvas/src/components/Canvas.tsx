import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Background, Controls, Panel, ReactFlow, useConnection, useOptionsStore, type ColorMode, type Connection, type Edge, type Node, type NodeChange, type OnConnectStartParams, type ReactFlowInstance } from '@xyflow/react';
import type { Diagnostic } from '@stc/core';
import { diagramView } from '@stc/core/query';
import type { DiagramNode, ModelDoc, ModelOp } from '@stc/schema';
import { addDiagram, addObject, connect, editDiagram, moveAttribute, nameLink, newObjectId, newObjectName, parseTags, removeAttribute, removeObject } from '../edit/ops.js';
import type { HostPort, RenamedMessage, StateMessage } from '../protocol.js';
import { buildGraph, connectEnd, GRID, modelTags, neighbourhood, pickDiagram, VIEW_LAYERS, type ViewEdge, type ViewLayer } from '../view/graph.js';
import { opensProblems, plainText, problemCounts, problemTarget, where, withNames, type ProblemCounts, type ProblemTarget } from '../view/problems.js';
import { autoLayoutNodes, clearSpot, fitBoxes, keepInView, movedNodes, nodeBoxes, onView, shownNodes, withNewNode } from '../view/layout.js';
import { routeEdges } from '../view/route.js';
import { BoxEditsContext, CanvasEnvContext, RevealContext, ShowObjectContext, SelectContext, ShowVvlContext, selectObjects, type BoxEdits, type CanvasEnv, type CanvasSelection } from './context.js';
import { FIELD_LABELS } from '../view/fields.js';
import { ObjectsPanel } from './ObjectsPanel.js';
import { PropertiesPanel } from './PropertiesPanel.js';
import { LearnMore } from './LearnMore.js';
import { NamesTable } from './NamesTable.js';
import { ProblemsDrawer } from './Problems.js';
import { renameQuestion, RenamePrompt, type RenameOp } from './RenamePrompt.js';
import { CrowsFootEdge, CrowsFootMarkers, GeneralisationEdge } from './CrowsFootEdge.js';
import { DRAWN_LINK, DrawnLink } from './DrawnLink.js';
import { GhostNode } from './GhostNode.js';
import { LinkPrompt, linkQuestion } from './LinkPrompt.js';
import { Landscape } from './Landscape.js';
import { ObjectNode } from './ObjectNode.js';
import { TableNode } from './TableNode.js';
import { VvlManager } from './VvlManager.js';

const nodeTypes = { object: ObjectNode, ghost: GhostNode, table: TableNode };
const edgeTypes = { crowsfoot: CrowsFootEdge, generalisation: GeneralisationEdge };

/** No edge is deleted or reconnected in place. A generalisation is not a relationship: nothing to select or focus (#147); its label names it for screen readers. */
export const edgeInteraction = (e: ViewEdge): Partial<Edge> => ({
  deletable: false,
  reconnectable: false,
  selectable: e.type === 'crowsfoot',
  focusable: e.type === 'crowsfoot',
  ...(e.type === 'generalisation' ? { ariaLabel: e.data.label } : { ariaLabel: e.data.title ? `${e.data.label}. ${e.data.title}` : e.data.label }),
});

export const CONNECT_HINT = 'Drop on the many side: it holds the foreign key, and the object you start from is the one side. To pick the FK column, start from its attribute row.';
export const ROW_HINT = 'Drop on the parent (the one side): the attribute you start from becomes the FK column.';

/** While a connect drag is in progress, says which end becomes what (#145). */
export function ConnectHint() {
  const inProgress = useConnection((c) => c.inProgress);
  // A key row's left handle takes FK columns, so a drag from it ends on the many side too.
  const fromRow = useConnection((c) => !!c.fromHandle?.id && c.fromHandle.type === 'source');
  return inProgress ? (
    <Panel position="bottom-center" className="stc-connect-hint" role="status">
      {fromRow ? ROW_HINT : CONNECT_HINT}
    </Panel>
  ) : null;
}

const LAYER_LABEL: Record<ViewLayer, string> = { conceptual: 'Conceptual', logical: 'Logical', physical: 'Physical' };
const LAYER_TIP: Record<ViewLayer, string> = {
  conceptual: 'The main business objects and how they relate, without attributes.',
  logical: 'Every object with its attributes, types and keys. Design the model here.',
  physical: 'The database tables STC generates from the logical layer. Read-only.',
};

export function LayerToggle({ value, onChange }: { value: ViewLayer; onChange(layer: ViewLayer): void }) {
  return (
    <fieldset className="stc-layers">
      <legend className="stc-sr-only">Layer</legend>
      {VIEW_LAYERS.map((l) => (
        <label key={l} title={LAYER_TIP[l]} className={l === value ? 'stc-layer stc-layer-on' : 'stc-layer'}>
          <input type="radio" name="stc-layer" value={l} aria-description={LAYER_TIP[l]} checked={l === value} onChange={() => onChange(l)} />
          {LAYER_LABEL[l]}
        </label>
      ))}
    </fieldset>
  );
}

/** A SCHEMA_INVALID from a canvas edit in plain words: which element, and which field to add, remove or fix. */
export function schemaFixText(doc: ModelDoc, d: Diagnostic): string | undefined {
  if (d.code !== 'SCHEMA_INVALID') return undefined;
  const o = doc.objects.find((x) => x.attributes.some((a) => a.id === d.objectId));
  const where = o ? `${o.attributes.find((a) => a.id === d.objectId)!.name} (in ${o.name})` : problemTarget(doc, d).group;
  // Ajv's wording: "must have required property 'x'", "must NOT have additional properties (x)"; else the path's last key.
  const [, missing] = /property '(\w+)'/.exec(d.message) ?? [];
  const [, extra] = /\((\w+)\)$/.exec(d.message) ?? [];
  const tail = d.path.split('/').pop() ?? '';
  const key = missing ?? extra ?? (/^[a-zA-Z]+$/.test(tail) ? tail : undefined);
  if (!key) return `${where}: check its fields.`;
  const label = FIELD_LABELS[key] ?? key;
  return `${where}: ${missing ? `set ${label}` : extra ? `remove ${label}` : `fix ${label}`}.`;
}

export function DiagnosticsBanner({ title, diagnostics, doc }: { title: string; diagnostics: readonly Diagnostic[]; doc?: ModelDoc }) {
  return (
    <div className="stc-banner stc-banner-error" role="alert">
      <strong>{title}</strong>
      <ul>
        {diagnostics.map((d, i) => (
          <li key={i}>
            <code>{d.code}</code> {doc ? (plainText(doc, d) ?? `${schemaFixText(doc, d) ?? `${where(doc, d.path)}:`} ${withNames(doc, d.message)}`) : <>{d.path && <code>{d.path}</code>} {d.message}</>}{' '}
            <LearnMore topic={d.code} about={d.code} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Escape cancels a connect drag in progress: the line goes away and the drop posts nothing. */
export function CancelConnectOnEscape({ onCancel }: { onCancel(): void }) {
  const cancelConnection = useOptionsStore((s) => s.cancelConnection);
  const inProgress = useConnection((c) => c.inProgress);
  useEffect(() => {
    if (!inProgress) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      onCancel();
      cancelConnection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inProgress, onCancel, cancelConnection]);
  return null;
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

/**
 * Keeps the previous object for an item whose content is unchanged, so after an edit React Flow neither
 * re-renders nor re-measures the nodes the edit did not touch (a new node object resets its measurement).
 */
export function useStable<T extends { id: string }>(items: T[]): T[] {
  const prev = useRef(new Map<string, [key: string, item: T]>());
  return useMemo(() => {
    const next = new Map<string, [string, T]>();
    const out = items.map((item) => {
      // shortcut: JSON keys compare by content (graph.ts builds every node the same way, so key order is stable); ~1 MB per edit at 10,000 rows.
      const key = JSON.stringify(item);
      const old = prev.current.get(item.id);
      const kept = old?.[0] === key ? old[1] : item;
      next.set(item.id, [key, kept]);
      return kept;
    });
    prev.current = next;
    return out;
  }, [items]);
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
  /** The same, for the table of names. */
  namesRequest?: number;
  /** The host's last answer to the table of names. */
  renamed?: RenamedMessage | null;
}

/** "a" or "b", for naming a diagram's tags in plain words. */
const tagList = (tags: readonly string[]): string => tags.map((t) => `"${t}"`).join(' or ');

/**
 * Inline name prompt for renames and diagrams. Posts nothing itself; an empty name submits nothing. With `tags` (a
 * diagram's filter as text) it also asks which tags the diagram shows; `known` lists the model's tags as a hint.
 * `check` returns what is wrong with a name: it shows, and nothing is submitted.
 */
function NameForm(props: {
  label: string;
  initial: string;
  submit: string;
  tags?: string;
  known?: readonly string[];
  hint?: ReactNode;
  check?(name: string): string | undefined;
  onSubmit(name: string, tags: string[]): void;
  onCancel(): void;
  children?: ReactNode;
}) {
  const [problem, setProblem] = useState<string>();
  const hintId = useId();
  return (
    <form
      className="stc-inline-form stc-rename"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = String(data.get('name') ?? '').trim();
        const wrong = name ? props.check?.(name) : undefined;
        setProblem(wrong);
        if (name && !wrong) props.onSubmit(name, parseTags(String(data.get('tags') ?? '')));
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // cancels this bar only, not the properties panel
        props.onCancel();
      }}
    >
      {props.children}
      <label>
        {props.label}{' '}
        <input name="name" defaultValue={props.initial} aria-describedby={props.hint ? hintId : undefined} aria-invalid={!!problem} autoFocus onFocus={(e) => e.currentTarget.select()} />
      </label>
      {props.tags !== undefined && (
        <label title="Separate tags with commas. Leave empty to show every object.">
          Only show objects tagged{' '}
          <input name="tags" defaultValue={props.tags} placeholder="every object" aria-describedby="stc-known-tags" />
          <span id="stc-known-tags" className="stc-muted">
            {props.known?.length ? ` Tags in this model: ${props.known.join(', ')}` : ' No object has a tag yet.'}
          </span>
        </label>
      )}
      <button type="submit">{props.submit}</button>
      <button type="button" onClick={props.onCancel}>
        Cancel
      </button>
      {props.hint && (
        <span id={hintId} className="stc-muted">
          {props.hint}
        </span>
      )}
      {problem && (
        <span className="stc-field-error" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}

/** Two frames on, React Flow has measured the diagram beside a panel that just opened or closed; sooner, it would use the old size. */
const onceMeasured = (run: () => void) => requestAnimationFrame(() => requestAnimationFrame(run));

/** The box a Shift gesture is on; none for the row being typed in and for the handles that links start from. */
const boxAt = (target: EventTarget): string | undefined => {
  const el = target as Element;
  return el.closest('.stc-add-row, .react-flow__handle') ? undefined : el.closest<HTMLElement>('.react-flow__node')?.dataset.id;
};
/** A press with Shift only selects: it must not start dragging the box or one of its rows. */
const holdStill = (e: MouseEvent) => {
  if (e.shiftKey && boxAt(e.target)) e.stopPropagation();
};

/** The diagram picker's value for every object without a saved diagram: offered when each diagram filters by tag. */
const ALL = '';

const SHORTCUTS =
  'Clicking an object or attribute selects it; an object also highlights its connections. Double-clicking opens its properties. Shift+click, or Shift+Enter on a focused object, adds an object to the selection or takes it out; with several selected, Enter opens the settings to change for all of them. Shortcuts on a selected object: Enter opens its properties (Escape closes them), A adds attributes, F2 renames, Delete removes. On a focused attribute, Alt+Up and Alt+Down move it. / or Ctrl+F searches.';

/**
 * Renders host state for one layer and turns user actions into op batches for the host. Holds no model
 * state and applies nothing (ARCHITECTURE §9): selection, viewport and an in-progress drag are view state.
 * Physical (D23) and ghost nodes are never deletable, and no handler here builds an op for them: shortcuts act
 * only on this model's objects on the conceptual and logical layers. Any node can be moved, since a move only
 * changes this model's diagram (D65: tables are placed by tbl_ id; the physical section is untouched). Connecting
 * physical tables that realize objects compiles to logical ops on those objects (connectEnd).
 */
export function Canvas({ state, layer, onLayerChange, host, rejected, landscapeRequest, namesRequest, renamed = null }: CanvasProps) {
  const colorMode = useColorMode();
  const doc = state?.doc ?? null;
  const [diagramId, setDiagramId] = useState<string>();
  const [mode, setMode] = useState<'diagram' | 'landscape' | 'names'>('diagram');
  // Names typed in the table of names and not applied yet; they survive closing it.
  const [nameDrafts] = useState(() => new Map<string, string>());
  const namesButton = useRef<HTMLButtonElement>(null);
  const [showVvls, setShowVvls] = useState(false);
  // The VVL a pill click opened the panel at; a fresh object per click, so a second click on it scrolls again.
  const [vvlFocus, setVvlFocus] = useState<{ ref: string; typing?: boolean }>();
  const showVvl = useCallback((ref: string, typing = false) => {
    setShowVvls(true);
    setVvlFocus({ ref, typing });
  }, []);
  // What the properties panel shows; the highlighted node is the selected object or the selected attribute's object.
  const [selection, select] = useState<CanvasSelection>(null);
  // Whether the properties panel is open; it follows the selection and closes when the selection clears.
  const [open, setOpen] = useState(false);
  // Focus mode: hops from the selected node that stay at full opacity.
  const [depth, setDepth] = useState(1);
  const dock = useRef<HTMLDivElement>(null);
  // Set when the panel should take focus once shown.
  const focusDock = useRef(false);
  const choose = useCallback((s: CanvasSelection, how?: 'focus') => {
    select(s);
    if (!how) return;
    setOpen(true);
    focusDock.current = true;
  }, []);
  useEffect(() => {
    if (!focusDock.current || !dock.current) return;
    focusDock.current = false;
    dock.current.focus();
  });
  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } } | null>(null);
  // Measured node sizes, handed back with the dragged node: a node object without them is re-measured on every move,
  // which at zoom other than 1 sets off a ResizeObserver loop error (#119).
  const sizes = useRef(new Map<string, { width: number; height: number }>());
  // Counts changes to `sizes`, so edges are routed round the boxes as measured.
  const [measured, setMeasured] = useState(0);
  // An object or diagram id being renamed.
  const [renaming, setRenaming] = useState<string | null>(null);
  // A rename waiting for the user to say whether the table or column name follows; `cancels` resets the panel's Name field.
  const [asking, setAsking] = useState<RenameOp | null>(null);
  const [cancels, setCancels] = useState(0);
  // A batch that adds a second link between two objects, or one to itself, waiting for the user's yes.
  const [linking, setLinking] = useState<ModelOp[] | null>(null);
  // Positions for a diagram the user is naming: from "New diagram", or a drag or auto-layout among all objects.
  const [seed, setSeed] = useState<DiagramNode[] | null>(null);
  // Without a diagram, where the boxes stood when an object was added, so adding one moves none of the others. Never saved.
  const [draft, setDraft] = useState<DiagramNode[]>([]);
  // Diagram ids before an addDiagram was posted, to switch to the one core adds (it assigns the id).
  const createdFrom = useRef<Set<string> | null>(null);
  // Object ids before an add was posted, to select the one core adds; any next state or rejection clears it.
  const addedFrom = useRef<Set<string> | null>(null);
  // Boxes whose row for a new attribute is open. shortcut: a half-typed name is lost when its box is panned out of view; keep the drafts here if that bites.
  const [addingTo, setAddingTo] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setAddingTo(new Set()), [layer]);
  // Attribute adds and moves made on the boxes. The host refuses a batch made before it answered the last one, so quick adds wait their turn.
  const waiting = useRef<{ ops: ModelOp[]; done(ok: boolean): void }[]>([]);
  const answered = useRef(state);
  // Whether the "New object name" bar is open (Add object names first, so the id slug comes from the real name).
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [flow, setFlow] = useState<ReactFlowInstance | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // From an FK tag: select the referenced table (focus mode) and centre it.
  const revealNode = useCallback(
    (id: string) => {
      select({ kind: 'object', id });
      void flow?.fitView({ nodes: [{ id }], maxZoom: 1, duration: 200 });
    },
    [flow],
  );
  // Set by Escape during a connect drag, so the drop that ends it posts nothing.
  const connectCancelled = useRef(false);
  const cancelConnect = useCallback(() => void (connectCancelled.current = true), []);
  // Where the connect gesture in progress started, and the id of the relationship it posted.
  const connectFrom = useRef<OnConnectStartParams | null>(null);
  const posted = useRef<string | undefined>(undefined);
  const startConnect = (_: unknown, from: OnConnectStartParams) => {
    connectCancelled.current = false;
    connectFrom.current = from;
    posted.current = undefined;
  };
  // The relationship just drawn and a place near where it was dropped: its sentence shows there once the host's state has it.
  const [drawn, setDrawn] = useState<{ id: string; at: { x: number; y: number } } | null>(null);
  // The Problems drawer starts open while the model has errors, until the user toggles it.
  const [drawerOpen, setDrawerOpen] = useState<boolean>();

  useEffect(() => {
    if (landscapeRequest) setMode('landscape');
  }, [landscapeRequest]);
  useEffect(() => {
    if (namesRequest) setMode('names');
  }, [namesRequest]);

  // Fresh host state supersedes the optimistic position of a dropped node.
  useEffect(() => {
    setDrag(null);
    const before = createdFrom.current;
    createdFrom.current = null;
    const added = before && state?.doc?.diagrams.find((d) => !before.has(d.id));
    if (added) setDiagramId(added.id);
    const objectsBefore = addedFrom.current;
    addedFrom.current = null;
    const obj = objectsBefore && state?.doc?.objects.find((o) => !objectsBefore.has(o.id));
    if (obj) {
      select({ kind: 'object', id: obj.id });
      if (layer === 'logical') setAddingTo((s) => new Set(s).add(obj.id));
      // Fit the new box together with the boxes in view (only those are rendered), never zooming in.
      const inView = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].map((e) => ({ id: e.dataset.id! }));
      if (flow) void flow.fitView({ nodes: [...inView, { id: obj.id }], maxZoom: Math.min(1, flow.getZoom()), duration: 200 });
    }
  }, [state]);
  useEffect(() => {
    addedFrom.current = null;
    if (rejected?.length) setDrawn(null);
  }, [rejected]);
  useEffect(() => {
    const ok = answered.current !== state;
    answered.current = state;
    waiting.current.shift()?.done(ok);
    if (waiting.current[0] && state) host.post({ type: 'ops', baseVersion: state.version, ops: waiting.current[0].ops });
  }, [state, rejected]);
  // / and Ctrl+F reach search from anywhere, including the body after a click on empty canvas; typing in a field keeps them.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f'))) return;
      if (!(e.target instanceof Element) || e.target.closest('input, textarea, select, .stc-panel, .stc-dock, .stc-names') || !searchRef.current) return;
      e.preventDefault();
      searchRef.current.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!selection) setOpen(false);
  }, [selection]);

  const registry = state?.registry;
  const ghosts = state?.ghosts;
  const importedVvls = state?.importedVvls;
  const diagram = doc && diagramId !== ALL ? pickDiagram(doc, diagramId) : undefined;
  const graph = useMemo(
    () =>
      doc
        ? // Without a diagram, the seed being named is the layout shown, so unsaved moves and auto-layout stay drawn (#140).
          buildGraph(diagram ? doc : { ...doc, diagrams: [{ id: 'dgm_unsaved', name: '', nodes: seed ?? draft }] }, layer, {
            ...(diagram ? { diagramId: diagram.id } : {}),
            ...(registry ? { registry } : {}),
            ...(ghosts ? { ghosts } : {}),
            ...(importedVvls ? { importedVvls } : {}),
          })
        : null,
    [doc, layer, diagram, seed, draft, registry, ghosts, importedVvls],
  );
  const routes = useMemo(
    () =>
      graph
        ? routeEdges(
            nodeBoxes(graph, sizes.current),
            graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...(e.type === 'crowsfoot' ? { label: e.data.label } : {}) })),
          )
        : undefined,
    [graph, measured],
  );
  const editable = doc !== null && layer !== 'physical';
  // Diagram and layout actions work on every layer.
  const layoutable = doc !== null;
  // Bumped when the model, diagram, layer or unsaved seed changes (and per press): an auto-layout that lands after that is dropped.
  const layoutRun = useRef(0);
  useEffect(() => {
    layoutRun.current++;
  }, [state?.version, diagram?.id, layer, seed]);
  // The diagram's nodes (or, without one, the unsaved seed), less objects its tags no longer select and tables re-physicalization removed: the next layout save drops them (D65, D66).
  const kept = useMemo(() => (doc ? onView(diagram?.nodes ?? seed ?? draft, diagramView(doc, diagram)) : []), [diagram, seed, draft, doc]);
  // A stub click: show the object on another diagram whose tags select it, or among all objects. Behind a ref so nodes see one stable function.
  const [revealing, setRevealing] = useState<string>();
  const showObjectNow = useRef<(id: string) => void>(() => {});
  showObjectNow.current = (id) => {
    if (!doc) return;
    const target = doc.diagrams.find((d) => d.id !== diagram?.id && diagramView(doc, d).objects.has(id));
    const name = doc.objects.find((o) => o.id === id)?.name ?? id;
    setDiagramId(target?.id ?? ALL);
    select({ kind: 'object', id });
    setRevealing(id);
    setNotice(target ? `Showing ${name} on diagram ${target.name}.` : `Showing ${name} among all objects: no diagram's tags include it.`);
  };
  const showObject = useCallback((id: string) => showObjectNow.current(id), []);
  // Behind a ref so nodes see one stable object.
  const boxEditsNow = useRef<BoxEdits>(null);
  const boxEdits = useMemo<BoxEdits>(
    () => ({
      openRow: (id) => boxEditsNow.current!.openRow(id),
      closeRow: (id, refocus) => boxEditsNow.current!.closeRow(id, refocus),
      add: (ops) => boxEditsNow.current!.add(ops),
      move: (id, index) => boxEditsNow.current!.move(id, index),
    }),
    [],
  );
  useEffect(() => {
    if (!revealing || !flow || !graph?.nodes.some((n) => n.id === revealing)) return;
    void flow.fitView({ nodes: [{ id: revealing }], maxZoom: 1, duration: 200 });
    setRevealing(undefined);
  }, [revealing, flow, graph]);
  const selectedAttr = selection?.kind === 'attribute' ? selection.id : undefined;
  const selected = useMemo(
    () => (selectedAttr ? (doc?.objects.find((o) => o.attributes.some((a) => a.id === selectedAttr))?.id ?? null) : selection?.kind === 'object' ? selection.id : null),
    [doc, selection, selectedAttr],
  );
  // Every selected box, whether one or several (#309); `selected` is set only for one, so several fade nothing.
  const selectedIds = useMemo<readonly string[]>(() => (selection?.kind === 'objects' ? selection.ids : selected ? [selected] : []), [selection, selected]);
  const several = selectedIds.length > 1;
  // The box a new object goes beside: the selected one, or the last that was (a new object is selected when it arrives).
  const lastSelected = useRef<string>(undefined);
  if (selectedIds.length) lastSelected.current = selectedIds.at(-1);
  const focus = useMemo(() => (graph && selected ? neighbourhood(graph.edges, selected, depth) : null), [graph, selected, depth]);
  // A selection that is not on this layer (switched layers, or the element went away) would dim every node: drop it.
  useEffect(() => {
    const left = selectedIds.filter((id) => graph?.nodes.some((n) => n.id === id));
    if (graph && left.length < selectedIds.length) select(selectObjects(left));
  }, [graph, selectedIds]);
  // Badge counts ride in node/edge data only where non-zero, so nodes without problems keep their data and skip re-rendering.
  const counts = useMemo(() => (doc && state ? problemCounts(doc, state.diagnostics) : new Map<string, ProblemCounts>()), [doc, state]);
  const focusClass = (set: Set<string> | undefined, id: string) => (set ? (set.has(id) ? 'stc-focus' : 'stc-dim') : '');
  const nodes = useStable(
    useMemo<Node[]>(
      () =>
        (graph?.nodes ?? []).map((n) => {
          const sel = selectedAttr && n.id === selected;
          const problems = counts.get(n.id);
          const adding = editable && addingTo.has(n.id);
          const picked = selectedIds.includes(n.id);
          return {
            ...n,
            // nopan: a double-click on an object opens its properties instead of zooming.
            className: `${focusClass(focus?.nodes, n.id)}${editable && n.type === 'object' ? ' nopan' : ''}${several && picked ? ' selected' : ''}`,
            // With its size, an edit does not hide the box while it is measured again, which would take the focus off its rows.
            ...(picked || adding || drag?.id === n.id ? { measured: sizes.current.get(n.id) } : {}),
            ...(drag?.id === n.id ? { position: drag.position } : {}),
            ...(sel || problems || adding ? { data: { ...n.data, ...(sel ? { selectedAttr } : {}), ...(problems ? { problems } : {}), ...(adding ? { adding } : {}) } } : {}),
            // Moving a ghost only changes this model's diagram, so ghosts drag like local objects.
            draggable: layoutable,
            connectable: (editable && n.type === 'object') || (n.data.kind === 'table' && n.data.object !== undefined),
            deletable: false,
            selectable: true,
            // Several are only drawn as selected (the class above): React Flow would drag them all together.
            selected: n.id === selected,
          };
        }),
      [graph, drag, editable, layoutable, selected, selectedIds, several, selectedAttr, focus, counts, addingTo],
    ),
  );
  // A box away from its place (being dragged) takes its edges along, unrouted.
  const home = drag && graph?.nodes.find((n) => n.id === drag.id)?.position;
  const moving = home && (home.x !== drag.position.x || home.y !== drag.position.y) ? drag.id : undefined;
  const edges = useMemo<Edge[]>(
    () =>
      (graph?.edges ?? []).map((e) => ({
        ...e,
        data: { ...e.data, ...(counts.has(e.id) ? { problems: counts.get(e.id) } : {}), ...(e.source !== moving && e.target !== moving ? { route: routes?.get(e.id) } : {}), ...(focus && !focus.edges.has(e.id) ? { dim: true } : {}) },
        className: focusClass(focus?.edges, e.id),
        ...edgeInteraction(e),
        selected: selection?.kind === 'relationship' && selection.id === e.id,
      })),
    [graph, selection, focus, counts, routes, moving],
  );
  // What the panel edits: the selected object (the last of several), or a selected relationship's source object.
  const anchor = selectedIds.at(-1) ?? (selection?.kind === 'relationship' ? graph?.edges.find((e) => e.id === selection.id)?.source : undefined);
  const docked = open && editable && anchor !== undefined;
  // Opening the panel narrows the diagram: keep in sight what was (#313). Only when it opens, not as the selection moves.
  useEffect(() => {
    const view = document.querySelector('.stc-flow')?.getBoundingClientRect();
    const panel = docked && dock.current?.getBoundingClientRect();
    if (!panel || !view?.width || !flow || !graph) return;
    const before = { width: Math.max(view.right, panel.right) - view.left, height: Math.max(view.bottom, panel.bottom) - view.top };
    const next = keepInView(nodeBoxes(graph, sizes.current), anchor!, flow.getViewport(), before, view);
    if (next) void flow.setViewport(next);
  }, [docked]);
  const env = useMemo<CanvasEnv | null>(() => (doc ? { doc, host, ...(registry ? { registry } : {}) } : null), [doc, host, registry]);

  if (!state) return <div className="stc-canvas stc-empty">Waiting for the model…</div>;
  const drawnRel = drawn ? doc?.relationships.find((r) => r.id === drawn.id) : undefined;
  const post = (ops: ModelOp[], physicalize?: 'required') => host.post({ type: 'ops', baseVersion: state.version, ops, ...(physicalize ? { physicalize } : {}) });
  /**
   * Posts a batch, asking first when it renames something whose table or column has a name to follow or keep (F2 and the panel alike),
   * or adds a relationship that repeats one or links an object to itself (drag and the panel alike).
   */
  const emit = (ops: ModelOp[]) => {
    if (linkQuestion(doc, ops)) return setLinking(ops);
    const rename = renameQuestion(doc, ops);
    if (!rename) return post(ops);
    // A question left open for another element is answered by moving on: that rename goes through, the names in use stay.
    if (pending && pending.op.id !== rename.op.id) post(pending.keep);
    setAsking(rename.op);
  };
  const pending = asking && editable ? renameQuestion(doc, [asking]) : undefined;
  const linkAsk = linking && linkQuestion(doc, linking);
  // Ghost (qualified) and physical ids never match: only this model's objects can be edited.
  const localObject = (id: string | null | undefined) => (editable && id ? doc!.objects.find((o) => o.id === id) : undefined);
  const renamingObject = localObject(renaming);
  const renamingDiagram = layoutable && renaming && renaming === diagram?.id ? diagram : undefined;
  /** Saves layout positions in the shown diagram. A model's first diagram is made without asking (#313); the all-objects view offers to create one. */
  const place = (nodes: DiagramNode[] | null) => {
    if (!nodes) setDrag(null);
    else if (diagram) emit([{ op: 'setLayout', diagramId: diagram.id, nodes }]);
    else if (doc!.diagrams.length) setSeed(nodes);
    else {
      createdFrom.current = new Set();
      emit(addDiagram('Main', nodes));
    }
  };
  const closePanel = () => {
    setOpen(false);
    if (anchor) document.querySelector<HTMLElement>(`.react-flow__node[data-id="${anchor}"]`)?.focus();
  };
  // Whether focus mode fades any box, which the canvas then says.
  const dimmed = focus !== null && focus.nodes.size < graph!.nodes.length;
  const showAll = () => {
    document.querySelector<HTMLElement>(`.react-flow__node[data-id="${selected}"]`)?.focus();
    select(null);
    // Every box, also one React Flow has not drawn yet and so would leave out of its own fitView.
    onceMeasured(() => {
      const view = document.querySelector('.stc-flow')?.getBoundingClientRect();
      if (view?.width && flow) void flow.setViewport(fitBoxes([...nodeBoxes(graph!, sizes.current).values()], view, 1), { duration: 200 });
    });
  };
  /** Selects and opens the properties of a local object, or of the attribute row the event came from. */
  const openFor = (target: EventTarget, id: string) => {
    const attr = (target as HTMLElement).closest<HTMLElement>('[data-attr]')?.dataset.attr;
    if (localObject(id)) choose(attr ? { kind: 'attribute', id: attr } : { kind: 'object', id }, 'focus');
  };
  /** Shift+click or Shift+Enter on a box: adds it to the selection, or takes it out. Boxes from other models cannot be changed here, so they stay out. */
  const toggle = (id: string) => {
    const own = (x: string) => graph!.nodes.some((n) => n.id === x && n.type !== 'ghost');
    if (!own(id)) return;
    const had = selectedIds.includes(id);
    const ids = had ? selectedIds.filter((x) => x !== id) : [...selectedIds.filter(own), id];
    select(selectObjects(ids));
    setNotice(`${had ? 'Took out' : 'Added'} ${graph!.nodes.find((n) => n.id === id)!.data.name}: ${ids.length} selected.`);
  };
  /** Keys on a box that Shift or several selected boxes give another meaning; captured, so React Flow does not select the one box first. */
  const onBoxKey = (e: KeyboardEvent) => {
    const id = boxAt(e.target);
    if (!id) return;
    if (e.key === 'Enter' && e.shiftKey) toggle(id);
    else if (e.key === 'Enter' && several && editable && selectedIds.includes(id) && !(e.target as Element).closest('.stc-vvl-pill, .stc-node-add')) choose(selection, 'focus');
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const queue = (ops: ModelOp[], done: (ok: boolean) => void) => {
    if (waiting.current.push({ ops, done }) === 1) post(ops);
  };
  /** Code list edits come fast (Tab, Enter), so they wait their turn. One still waiting is not sent twice: the second would change nothing, and the host does not answer that. */
  const editList = (ops: ModelOp[]) =>
    new Promise<boolean>((done) => (waiting.current.some((w) => JSON.stringify(w.ops) === JSON.stringify(ops)) ? done(true) : queue(ops, done)));
  boxEditsNow.current = {
    openRow: (id) => {
      if (!localObject(id) || layer !== 'logical') return;
      setAddingTo(new Set(addingTo).add(id));
      document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] .stc-add-row textarea`)?.focus(); // already open
    },
    closeRow: (id, refocus) => {
      setAddingTo((s) => new Set([...s].filter((x) => x !== id)));
      if (refocus) document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.focus();
    },
    add: (ops) => new Promise((done) => queue(ops, done)),
    move: (id, index) => {
      const obj = editable ? doc!.objects.find((o) => o.attributes.some((a) => a.id === id)) : undefined;
      const from = obj?.attributes.findIndex((a) => a.id === id);
      // Until the host answers, the rows on screen are not the ones to count from.
      if (!obj || index === from || waiting.current.length) return;
      const [{ name }, count] = [obj.attributes[from!]!, obj.attributes.length];
      if (index < 0 || index >= count) return setNotice(`${name} is already ${index < 0 ? 'first' : 'last'}.`);
      select({ kind: 'attribute', id });
      setNotice(`Moved ${name} to place ${index + 1} of ${count}.`);
      queue(moveAttribute(id, obj.id, index), (ok) => ok || setNotice(`${name} was not moved.`));
    },
  };

  /**
   * A connect gesture. From an object, that object is the one side (#210), wherever on the other box it is dropped.
   * From an attribute row, the source end gets the FK (#81). Posts nothing after Escape.
   */
  const link = (c: Connection) => {
    let [child, parent] = [connectEnd(graph!, c.source, c.sourceHandle), connectEnd(graph!, c.target, c.targetHandle)];
    if (connectCancelled.current || !child || !parent) return;
    const from = connectFrom.current;
    if (from && !from.handleId) [child, parent] = from.handleType === 'source' ? [{ object: parent.object }, child] : [{ object: child.object }, parent];
    const ops = connect(doc!, child, parent);
    posted.current = (ops[0] as { id: string }).id;
    emit(ops);
  };
  /** After a connect gesture that posted a link: opens its sentence near where it was dropped, clear of the boxes: over a dot it would take the press of the next drag (#301). */
  const showDrawn = (e: globalThis.MouseEvent | TouchEvent) => {
    const p = 'changedTouches' in e ? e.changedTouches[0] : e;
    const view = document.querySelector('.stc-flow')?.getBoundingClientRect();
    if (posted.current && p && view) {
      const boxes = [...document.querySelectorAll('.stc-flow .react-flow__node')].map((n) => n.getBoundingClientRect()).map((b) => ({ x: b.x - view.x, y: b.y - view.y, width: b.width, height: b.height }));
      setDrawn({ id: posted.current, at: clearSpot({ x: p.clientX - view.left, y: p.clientY - view.top }, DRAWN_LINK, view, boxes) });
    }
    posted.current = undefined;
  };

  /** From the Problems drawer: shows the diagram, selects the element (focus mode), opens its properties and centres it. */
  const reveal = (t: ProblemTarget) => {
    setMode('diagram');
    if (t.selection) choose(t.selection, editable ? 'focus' : undefined);
    const edge = graph?.edges.find((e) => e.id === t.element);
    const ids = edge ? [edge.source, edge.target] : t.element ? [t.element] : [];
    if (ids.length) onceMeasured(() => void flow?.fitView({ nodes: ids.map((id) => ({ id })), maxZoom: 1, duration: 200 }));
  };

  const onNodesChange = (changes: Iterable<NodeChange>) => {
    let resized = false;
    for (const c of changes) {
      if (c.type === 'position' && c.position) setDrag({ id: c.id, position: c.position });
      if (c.type === 'dimensions' && c.dimensions) {
        const old = sizes.current.get(c.id);
        resized ||= old?.width !== c.dimensions.width || old.height !== c.dimensions.height;
        sizes.current.set(c.id, c.dimensions);
      }
      if (c.type === 'select') select((s) => (c.selected ? { kind: 'object', id: c.id } : s?.kind === 'object' && s.id === c.id ? null : s));
    }
    if (resized) setMeasured((n) => n + 1);
  };

  const jump = () => {
    const q = query.trim().toLowerCase();
    const all = graph?.nodes ?? [];
    const hit = q ? (all.find((n) => n.data.name.toLowerCase() === q) ?? all.find((n) => n.data.name.toLowerCase().includes(q) || n.id.includes(q))) : undefined;
    if (!hit) return setNotice(q ? `No object matches "${query.trim()}".` : '');
    setNotice(`Showing ${hit.data.name}.`);
    select({ kind: 'object', id: hit.id });
    if (localObject(hit.id)) setOpen(true);
    onceMeasured(() => void flow?.fitView({ nodes: [{ id: hit.id }], maxZoom: 1, duration: 200 }));
    document.querySelector<HTMLElement>(`.react-flow__node[data-id="${hit.id}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      return closePanel();
    }
    // The VVL pill and + Add attribute are buttons of their own: Enter and Space press them, not the node's shortcuts.
    if (target.closest('input, textarea, select, .stc-panel, .stc-dock, .stc-names, .stc-vvl-pill, .stc-node-add')) return;
    if (e.key === 'Escape' && several) return select(null);
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (several && editable && (['Delete', 'Backspace', 'F2'].includes(e.key) || e.key.toLowerCase() === 'a')) {
      e.preventDefault();
      return setNotice('Nothing changed: this key works on one object at a time. Click one first.');
    }
    const obj = localObject(target.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? selected);
    if (!obj) return;
    const attr = target.closest<HTMLElement>('[data-attr]')?.dataset.attr;
    if ((e.key === 'Delete' || e.key === 'Backspace') && attr) emit(removeAttribute(doc!, attr));
    else if (e.key === 'Delete' || e.key === 'Backspace') emit(removeObject(doc!, obj.id));
    else if (e.key === 'F2') setRenaming(obj.id);
    // preventDefault below stops Enter from also clicking the focused header button.
    else if (e.key === 'Enter' && target.closest('.react-flow__node')) openFor(target, obj.id);
    else if (e.key.toLowerCase() === 'a' && layer === 'logical') boxEdits.openRow(obj.id);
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
            <select value={diagram?.id ?? ALL} onChange={(e) => setDiagramId(e.target.value)}>
              {doc.diagrams.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
              {/* An unfiltered diagram already shows every object. */}
              {(!diagram || doc.diagrams.every((d) => d.tags?.length)) && <option value={ALL}>All objects</option>}
            </select>
          </label>
        )}
        {layoutable && diagram && mode === 'diagram' && (
          <button type="button" title="Rename this diagram or change which tags it shows" onClick={() => setRenaming(diagram.id)}>
            Edit diagram
          </button>
        )}
        {layoutable && mode === 'diagram' && (
          <button type="button" title="Save the current positions as a new diagram" onClick={() => graph && setSeed(shownNodes(kept, graph))}>
            New diagram
          </button>
        )}
        {doc && (
          <button
            type="button"
            disabled={!layoutable || mode !== 'diagram'}
            title={diagram ? 'Arrange this diagram automatically' : 'Arrange automatically and save the layout in a new diagram'}
            onClick={() => {
              if (!graph) return;
              const run = ++layoutRun.current;
              void autoLayoutNodes(kept, graph, sizes.current).then((nodes) => run === layoutRun.current && place(nodes));
            }}
          >
            Auto-layout
          </button>
        )}
        {doc && (
          <button
            ref={namesButton}
            type="button"
            aria-pressed={mode === 'names'}
            disabled={!doc.objects.length}
            title="Show every name in one table and change many at once"
            onClick={() => setMode(mode === 'names' ? 'diagram' : 'names')}
          >
            Names
          </button>
        )}
        {doc && (
          <button type="button" aria-pressed={showVvls} disabled={mode === 'names'} onClick={() => (setShowVvls(!showVvls), setVvlFocus(undefined))}>
            Code lists
          </button>
        )}
        {doc && (
          <button
            type="button"
            disabled={mode !== 'diagram'}
            title={
              selectedIds.length
                ? `Open the SQL for the ${several ? `${selectedIds.length} ` : ''}selected ${layer === 'physical' ? 'table' : 'object'}${several ? 's' : ''} in a new tab`
                : 'Write the SQL for the whole model to a folder. Select objects first to get the SQL for only those.'
            }
            onClick={() => host.post({ type: 'generateSql', ids: selectedIds })}
          >
            Generate SQL
          </button>
        )}
        {doc && (
          <input
            ref={searchRef}
            type="search"
            disabled={mode === 'names'}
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
        {editable && mode === 'diagram' && (
          <button
            type="button"
            title="Name a new object on this layer"
            onClick={() => setAdding(true)}
          >
            Add object
          </button>
        )}
        {doc && <span className="stc-title">{doc.model.name}</span>}
        <span aria-live="polite" className="stc-notice">
          {notice}
        </span>
      </div>
      {adding && editable && (
        <NameForm
          label="New object name"
          initial={newObjectName(doc!)}
          submit="Create object"
          onCancel={() => setAdding(false)}
          onSubmit={(name) => {
            addedFrom.current = new Set(doc!.objects.map((o) => o.id));
            const nodes = withNewNode(kept, graph!, nodeBoxes(graph!, sizes.current), newObjectId(doc!, name), lastSelected.current);
            emit([...addObject(name, layer, diagram?.tags?.[0]), ...(diagram ? [{ op: 'setLayout' as const, diagramId: diagram.id, nodes }] : [])]);
            if (!diagram) setDraft(nodes);
            setAdding(false);
          }}
        />
      )}
      {(renamingObject ?? renamingDiagram) && (
        <NameForm
          key={renaming}
          label={renamingDiagram ? `Name of diagram ${renamingDiagram.name}` : `Rename ${renamingObject!.name}`}
          initial={(renamingObject ?? renamingDiagram)!.name}
          submit={renamingDiagram ? 'Save' : 'Rename'}
          {...(renamingDiagram ? { tags: (renamingDiagram.tags ?? []).join(', '), known: modelTags(doc!) } : {})}
          onCancel={() => setRenaming(null)}
          onSubmit={(name, tags) => {
            if (renamingObject && name !== renamingObject.name) emit([{ op: 'updateObject', id: renamingObject.id, set: { name } }]);
            const ops = renamingDiagram ? editDiagram(renamingDiagram, name, tags) : [];
            if (ops.length) emit(ops);
            setRenaming(null);
          }}
        />
      )}
      {pending && (
        <RenamePrompt
          key={`${pending.op.id} ${pending.op.set.name}`}
          rename={pending}
          onAnswer={(follow) => {
            setAsking(null);
            if (follow) post(pending.follow, pending.pinned ? 'required' : undefined);
            else post(pending.keep);
          }}
          onCancel={() => {
            setAsking(null);
            setCancels(cancels + 1);
          }}
        />
      )}
      {linking && linkAsk && (
        <LinkPrompt
          ask={linkAsk}
          onYes={(name) => {
            const ops = name ? nameLink(doc!, linking, name) : linking;
            setLinking(null);
            // A name changes the id the sentence waits for.
            setDrawn((d) => d && { ...d, id: (ops[0] as { id: string }).id });
            post(ops);
          }}
          onCancel={() => {
            setLinking(null);
            setDrawn(null);
          }}
        />
      )}
      {seed && layoutable && (
        <NameForm
          label="New diagram name"
          initial={doc!.diagrams.length ? `Diagram ${doc!.diagrams.length + 1}` : 'Main'}
          submit="Create diagram"
          tags=""
          known={modelTags(doc!)}
          onCancel={() => {
            setSeed(null);
            setDrag(null);
          }}
          onSubmit={(name, tags) => {
            createdFrom.current = new Set(doc!.diagrams.map((d) => d.id));
            // Positions only for what the new diagram's tags select.
            emit(addDiagram(name, onView(seed, diagramView(doc!, { tags })), tags));
            setSeed(null);
          }}
        >
          {!diagram && (
            <span>
              Positions are saved in a diagram{doc!.diagrams.length ? ', and the all-objects view is not one' : ''}. Create one to keep this layout.
            </span>
          )}
        </NameForm>
      )}
      {!doc && <DiagnosticsBanner title="The model cannot be shown until these problems are fixed." diagnostics={state.diagnostics} />}
      {/* While the panel appears (theme.css stc-dock-arm) presses land here: a double-click on ⋯ must not take focus off the node. */}
      <div className="stc-body" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
        <div className="stc-overlays">
          {doc && mode !== 'names' && (
            <ProblemsDrawer
              doc={doc}
              diagnostics={state.diagnostics}
              open={drawerOpen ?? opensProblems(state.diagnostics)}
              onToggle={setDrawerOpen}
              reveal={reveal}
              applyFix={(f) => host.post({ type: 'ops', baseVersion: state.version, ops: f.ops as ModelOp[], ...(f.physicalize ? { physicalize: f.physicalize } : {}) })}
            />
          )}
          {rejected && rejected.length > 0 && mode !== 'names' && <DiagnosticsBanner title="The last change was rejected." diagnostics={rejected} doc={doc ?? undefined} />}
          {doc && mode === 'diagram' && layer === 'physical' && state.physicalStale && (
            <div className="stc-banner stc-banner-warn" role="status">
              The physical layer is out of date with the logical model. Run <strong>STC: Physicalize</strong> to regenerate it.
            </div>
          )}
        </div>
        {mode === 'names' && doc && (
          <NamesTable
            doc={doc}
            drafts={nameDrafts}
            answer={renamed}
            onRename={(rows) => host.post({ type: 'renameAll', baseVersion: state.version, rows })}
            onClose={(count) => {
              setMode('diagram');
              if (count !== undefined) setNotice(`Renamed ${count} ${count === 1 ? 'name' : 'names'}. Undo reverts all.`);
              namesButton.current?.focus();
            }}
          />
        )}
        {mode === 'landscape' &&
          (registry ? (
            <Landscape registry={registry} {...(doc ? { doc } : {})} {...(ghosts ? { ghosts } : {})} {...(colorMode ? { colorMode } : {})} />
          ) : (
            <div className="stc-empty">No registry was found for this workspace, so there is no landscape to show.</div>
          ))}
        {mode === 'diagram' && env && (
          <CanvasEnvContext.Provider value={env}>
            <SelectContext.Provider value={choose}>
            <ShowVvlContext.Provider value={showVvl}>
            <RevealContext.Provider value={revealNode}>
            <ShowObjectContext.Provider value={showObject}>
            <BoxEditsContext.Provider value={boxEdits}>
            <CrowsFootMarkers />
            {nodes.length === 0 && (
              <div className="stc-empty">
                {diagram?.tags?.length
                  ? `No ${LAYER_LABEL[layer].toLowerCase()} objects have the tag ${tagList(diagram.tags)}. ${editable ? `An object added here gets the tag "${diagram.tags[0]}". ` : ''}To show an object here, give it one of these tags in its properties.`
                  : `No ${LAYER_LABEL[layer].toLowerCase()} elements in this model.`}
              </div>
            )}
            <div
              className="stc-flow"
              aria-describedby="stc-shortcuts"
              onPointerDownCapture={holdStill}
              onMouseDownCapture={holdStill}
              onClickCapture={(e) => {
                const id = e.shiftKey && boxAt(e.target);
                if (!id) return;
                e.stopPropagation(); // the click must not also select this box alone
                toggle(id);
              }}
              onKeyDownCapture={onBoxKey}
            >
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
                onNodeDragStop={(_, node) => place(graph && movedNodes(kept, graph, node.id, node.position))}
                nodesDraggable={layoutable}
                nodesConnectable
                onConnectStart={startConnect}
                onClickConnectStart={startConnect}
                onClickConnectEnd={showDrawn}
                onConnect={link}
                onConnectEnd={(e, s) => {
                  // A drop on a handle went through onConnect; otherwise the node under the pointer is an object-level end.
                  if (s.isValid) return showDrawn(e);
                  if (!s.fromNode || !s.fromHandle) return;
                  const p = 'changedTouches' in e ? e.changedTouches[0] : e;
                  const to = p && document.elementFromPoint(p.clientX, p.clientY)?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
                  // A drop back on the start node is a slip, not a self-relationship (use the handles or the form for that).
                  if (!to || to === s.fromNode.id) return;
                  const from = s.fromHandle.id ?? null;
                  link(s.fromHandle.type === 'source' ? { source: s.fromNode.id, sourceHandle: from, target: to, targetHandle: null } : { source: to, sourceHandle: null, target: s.fromNode.id, targetHandle: from });
                  showDrawn(e);
                }}
                onNodeClick={(_e, n) => n.type === 'object' && choose({ kind: 'object', id: n.id })}
                // In the row for a new attribute a double-click selects a word.
                onNodeDoubleClick={(e, n) => !e.shiftKey && !(e.target as HTMLElement).closest('.stc-add-row, .stc-node-add, .stc-vvl-pill') && openFor(e.target, n.id)}
                onEdgeClick={(_e, ed) => editable && doc!.relationships.some((r) => r.id === ed.id) && select({ kind: 'relationship', id: ed.id })}
                onEdgeDoubleClick={(_e, ed) => editable && doc!.relationships.some((r) => r.id === ed.id) && choose({ kind: 'relationship', id: ed.id }, 'focus')}
                onPaneClick={() => select(null)}
                edgesReconnectable={false}
                deleteKeyCode={null}
                // Shift adds boxes to the selection; React Flow would start a selection rectangle.
                selectionKeyCode={null}
                snapToGrid
                snapGrid={[GRID, GRID]}
                fitView
                minZoom={0.1}
                onlyRenderVisibleElements
                // Lifted edges run over the other boxes and take the clicks meant for them (#216).
                elevateEdgesOnSelect={false}
                proOptions={{ hideAttribution: true }}
              >
                <Background gap={GRID} />
                <Controls showInteractive={false} />
                <CancelConnectOnEscape onCancel={cancelConnect} />
                <ConnectHint />
              </ReactFlow>
              {drawnRel && <DrawnLink key={drawnRel.id} doc={doc!} rel={drawnRel} at={drawn!.at} emit={emit} onClose={() => setDrawn(null)} />}
            </div>
            {docked && (
              <div ref={dock} className="stc-dock" role="dialog" aria-label="Properties" tabIndex={-1}>
                <button type="button" className="stc-link stc-dock-close" aria-label="Close properties" onClick={closePanel}>
                  Close
                </button>
                {/* A link inside the panel replaces its content, so focus goes back to the panel rather than being lost. */}
                {selection?.kind === 'objects' ? (
                  <ObjectsPanel doc={doc!} ids={selection.ids} emit={emit} layer={layer} />
                ) : (
                  <PropertiesPanel key={cancels} doc={doc!} selection={selection} select={(s) => choose(s, s ? 'focus' : undefined)} emit={emit} addCodeList={(ref, ops) => void editList(ops).then((ok) => ok && showVvl(ref, true))} diagnostics={state.diagnostics} layer={layer} />
                )}
              </div>
            )}
            </BoxEditsContext.Provider>
            </ShowObjectContext.Provider>
            </RevealContext.Provider>
            </ShowVvlContext.Provider>
            </SelectContext.Provider>
          </CanvasEnvContext.Provider>
        )}
        {doc && showVvls && mode !== 'names' && (
          <VvlManager
            doc={doc}
            editable
            emit={editList}
            goTo={(location) => host.post({ type: 'goToSource', location })}
            {...(importedVvls ? { imported: importedVvls } : {})}
            {...(state?.vvlUsesElsewhere ? { usesElsewhere: state.vvlUsesElsewhere } : {})}
            {...(vvlFocus ? { focus: vvlFocus } : {})}
          />
        )}
      </div>
      {/* Below the diagram, so it covers no box (#301), and always there, so nothing shifts as the selection comes and goes. */}
      {doc && mode === 'diagram' && (
        <div className="stc-depth">
          {several && (
            <span>
              {selectedIds.length} selected{' '}
              {editable && !docked && (
                <button type="button" className="stc-link" title="Change settings for all of them (Enter)" onClick={() => choose(selection, 'focus')}>
                  Change together
                </button>
              )}
            </span>
          )}
          {localObject(selected) && (
            <button type="button" className="stc-link" title="Rename this object (F2)" onClick={() => setRenaming(selected)}>
              Rename {localObject(selected)!.name}
            </button>
          )}
          {selected && (
            <label title="How many hops of connections stay highlighted">
              Connection depth{' '}
              <input type="number" min={1} max={9} value={depth} onChange={(e) => setDepth(Math.max(1, Math.trunc(Number(e.target.value)) || 1))} />
            </label>
          )}
          {dimmed && (
            <div className="stc-focus-note">
              <span>
                Showing {graph!.nodes.find((n) => n.id === selected)?.data.name} and its neighbours.
              </span>{' '}
              <button type="button" className="stc-link" onClick={showAll}>
                Show all
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

