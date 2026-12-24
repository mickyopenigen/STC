// Canvas ↔ host message protocol (ARCHITECTURE §9, Decision 11). The host (packages/vscode) owns the
// TextDocument and applies ops; the canvas renders `state` and emits op batches. Shared by both sides.
import type { Diagnostic, NameRow } from '@stc/core';
import type { SourceLocation, VvlUseElsewhere } from '@stc/core/query';
import type { ModelDoc, ModelObject, ModelOpBatch, RegistryDoc, Vvl } from '@stc/schema';
import type { GuideTopic } from './view/guide.js';

// ── host → canvas ──────────────────────────────────────────────────────────

/** The whole document as the host last parsed it. Sent on load, after every edit and on external changes. */
export interface StateMessage {
  type: 'state';
  /** TextDocument version the state was read from; echoed back as `baseVersion` on ops. */
  version: number;
  /** Null when the text does not parse or fails the schema; `diagnostics` then say why and editing is off. */
  doc: ModelDoc | null;
  diagnostics: Diagnostic[];
  /** The workspace registry, for registry-link sources in "driven by" tooltips. */
  registry?: RegistryDoc;
  /** True when the stored physical section differs from what physicalize would produce now. */
  physicalStale: boolean;
  /** Imported objects that this model's diagrams place or registry links join (`<modelId>:<objectId>` refs), for read-only ghost nodes and landscape names. */
  ghosts?: GhostObject[];
  /** VVLs this model imports, resolved through the registry. An import missing here was not found. */
  importedVvls?: ImportedVvl[];
  /** Where other registry models use this model's VVLs; the canvas does not delete those. */
  vvlUsesElsewhere?: VvlUseElsewhere[];
}

/** An object from another registry model, as the host resolved it. The canvas never edits it. */
export interface GhostObject {
  /** The qualified ref as written in the diagram: `<modelId>:<objectId>`. */
  ref: string;
  object: ModelObject;
  /** JSON pointer to the object in its own model file, for "Open source model". */
  path: string;
}

/** A VVL from another registry model, as the host resolved it, for the read-only allowed-values panel. */
export interface ImportedVvl {
  /** The qualified ref as the import names it: `<modelId>:<vvlId>`. */
  ref: string;
  /** Name of the model that defines it, for "Defined in". */
  modelName: string;
  vvl: Vvl;
  /** JSON pointer to the VVL in its own model file, for go to source. */
  path: string;
}

/** An op batch the host refused (stale baseVersion or validation failure). Fresh state follows. */
export interface RejectedMessage {
  type: 'rejected';
  baseVersion: number;
  diagnostics: Diagnostic[];
}

/** The answer to `renameAll`. Without errors every name was changed and fresh state follows; with errors nothing was. */
export interface RenamedMessage {
  type: 'renamed';
  /** `line` is the row's, and is left out when the error is about no row in particular. */
  errors: { line?: number; message: string }[];
}

/** Switches the canvas to a view, e.g. for `STC: Open Registry Landscape`, or the table of names after an import. View state only; nothing is edited. */
export interface ShowMessage {
  type: 'show';
  view: 'landscape' | 'names';
}

export type HostToCanvas = StateMessage | RejectedMessage | RenamedMessage | ShowMessage;

// ── canvas → host ──────────────────────────────────────────────────────────

/** The webview is listening; the host replies with `state`. */
export interface ReadyMessage {
  type: 'ready';
}

/** One user action = one batch = one WorkspaceEdit = one undo step. Never targets physical elements (D23). */
export interface OpsMessage {
  type: 'ops';
  baseVersion: number;
  ops: ModelOpBatch;
  /** Regenerate the physical layer even when the ops are empty or layout-only (a diagnostic Fix's `physicalize`); 'required' refuses the batch when that fails. */
  physicalize?: true | 'required';
}

/** The table of names: core's renameMany turns the rows into one batch, one undo step. `old` is an element id. The host answers `renamed`. */
export interface RenameAllMessage {
  type: 'renameAll';
  baseVersion: number;
  rows: NameRow[];
}

/** "Go to source": reveal a model or registry location (from @stc/core/query drivenBy). */
export interface GoToSourceMessage {
  type: 'goToSource';
  location: SourceLocation;
}

/** "Learn more": open the user guide at a topic. Never a path or URL; the host accepts only topics it knows (isGuideTopic). */
export interface OpenGuideMessage {
  type: 'openGuide';
  topic: GuideTopic;
}

/** "Generate SQL": for the selected objects or tables, or for the whole model when `ids` is empty. The host works out the tables. */
export interface GenerateSqlMessage {
  type: 'generateSql';
  /** `obj_` ids, or on the Physical layer `tbl_` ids; a box from another model has a qualified id. */
  ids: readonly string[];
}

export type CanvasToHost = ReadyMessage | OpsMessage | RenameAllMessage | GoToSourceMessage | OpenGuideMessage | GenerateSqlMessage;

/** What the canvas needs from its host: VS Code's webview API, or a stub in the harness and tests. */
export interface HostPort {
  post(message: CanvasToHost): void;
}

export function isHostToCanvas(data: unknown): data is HostToCanvas {
  const type = (data as { type?: unknown } | null)?.type;
  return type === 'state' || type === 'rejected' || type === 'renamed' || type === 'show';
}
