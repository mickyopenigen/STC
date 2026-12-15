import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelDoc, RegistryDoc } from '@stc/schema';

const ROOT = join(import.meta.dirname, '../../../examples/retail-lending/models');

/** Every example model, by file path relative to examples/retail-lending/models. */
export const exampleModels: [string, ModelDoc][] = readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.model.json'))
  .sort()
  .map((f) => [f.replaceAll('\\', '/'), JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as ModelDoc]);

export const exampleRegistry = JSON.parse(readFileSync(join(ROOT, 'registry.json'), 'utf8')) as RegistryDoc;

export function exampleModel(id: string): ModelDoc {
  const found = exampleModels.find(([, d]) => d.model.id === id);
  if (!found) throw new Error(`no example model ${id}`);
  return found[1];
}
