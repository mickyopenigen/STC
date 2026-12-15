// Workspace RegistryView (ARCHITECTURE §8): registry.json found by walking up from a model, with every registered
// model read through `read`, which the extension backs with open (possibly dirty) TextDocuments before disk.
import { dirname, join, resolve } from 'node:path';
import { createRegistryView, load, modelKind, registryKind, type RegistryView } from '@stc/core';
import type { ModelDoc } from '@stc/schema';

/** File text, or undefined when the file does not exist or cannot be read. */
export type ReadText = (path: string) => Promise<string | undefined>;

export interface WorkspaceRegistry {
  path: string;
  view: RegistryView;
}

/** Nearest registry.json at or above `from` that loads. Models that are missing or do not load stay out of the view. */
export async function workspaceRegistry(from: string, read: ReadText): Promise<WorkspaceRegistry | undefined> {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const path = join(dir, 'registry.json');
    const text = await read(path);
    if (text !== undefined) {
      const reg = load(text, registryKind);
      // A registry that does not load is reported by STC: Validate; edits then run unchecked (REF_CROSS_UNCHECKED).
      if (!reg.ok) return undefined;
      const models = new Map<string, ModelDoc>();
      for (const m of reg.doc.models) {
        const modelText = await read(resolve(dir, m.path));
        const loaded = modelText === undefined ? undefined : load(modelText, modelKind);
        if (loaded?.ok) models.set(m.id, loaded.doc);
      }
      return { path, view: createRegistryView(reg.doc, models) };
    }
    if (dirname(dir) === dir) return undefined;
  }
}
