import { validateModel, type ModelDoc, type ModelOp } from '@stc/schema';
import { schemaDiagnostics } from '../doc/engine.js';
import type { DocumentKind, OpContext } from '../doc/kind.js';
import { withDiagnosticLevels } from '../validate/codes.js';
import { checkPhysical } from '../physicalize/engine.js';
import { modelRules } from './rules.js';
import { modelOps } from './ops/index.js';
import { upgradeBusinessKey } from './upgrade.js';

const DEFAULT_GRID = 20;

export const modelKind: DocumentKind<ModelDoc, ModelOp> = {
  kind: 'model',
  formatVersions: ['1'],
  validateSchema: (v) => schemaDiagnostics(validateModel, v),
  upgrade: upgradeBusinessKey,
  sectionOrder: ['$schema', 'formatVersion', 'model', 'settings', 'imports', 'vvls', 'objects', 'relationships', 'physical', 'diagrams'],
  collections: [
    { pointer: '/imports', idKey: 'model', order: 'byId' },
    { pointer: '/vvls', idKey: 'id', order: 'byId' },
    { pointer: '/vvls/*/values', idKey: 'code', order: 'preserve' }, // author order (D50)
    { pointer: '/objects', idKey: 'id', order: 'byId' },
    { pointer: '/objects/*/attributes', idKey: 'id', order: 'preserve' },
    { pointer: '/relationships', idKey: 'id', order: 'byId' },
    { pointer: '/physical', idKey: 'id', order: 'byId' },
    { pointer: '/physical/*/columns', idKey: 'id', order: 'preserve' },
    { pointer: '/diagrams', idKey: 'id', order: 'byId' },
    { pointer: '/diagrams/*/nodes', idKey: 'ref', order: 'byId' },
  ],
  // Structural sharing: anything already normalized is returned as the same reference, so an op
  // copies only the path it touched (large models in the editor, P1).
  normalize(doc) {
    const grid = doc.settings.layout?.grid ?? DEFAULT_GRID;
    const snap = (n: number): number => Math.round(n / grid) * grid + 0; // + 0 turns -0 into 0
    const imports = mapShared(doc.imports, (i) => (isSorted(i.vvls) ? i : { ...i, vvls: [...i.vvls].sort() }));
    const objects = mapShared(doc.objects, (o) => (isSorted(o.layers) ? o : { ...o, layers: [...o.layers].sort() as typeof o.layers }));
    const diagrams = mapShared(doc.diagrams, (d) => {
      const nodes = mapShared(d.nodes, (n) => {
        const x = snap(n.x);
        const y = snap(n.y);
        return Object.is(x, n.x) && Object.is(y, n.y) ? n : { ...n, x, y };
      });
      return nodes === d.nodes ? d : { ...d, nodes };
    });
    return imports === doc.imports && objects === doc.objects && diagrams === doc.diagrams ? doc : { ...doc, imports, objects, diagrams };
  },
  ops: modelOps,
  // Physical checks never block apply (Decision 4). settings.diagnostics re-levels warnings, so a promoted one blocks apply.
  rules: [...modelRules, { gates: ['validate', 'check'] as const, check: (doc: ModelDoc, ctx: OpContext) => checkPhysical(doc, ctx, modelKind) }].map((r) => ({
    ...r,
    check: (doc: ModelDoc, ctx: OpContext) => withDiagnosticLevels(doc.settings.diagnostics, r.check(doc, ctx)),
  })),
};

/** Like map, but returns `xs` itself when `f` returned every element unchanged. */
function mapShared<T>(xs: T[], f: (x: T) => T): T[] {
  let out: T[] | undefined;
  for (let i = 0; i < xs.length; i++) {
    const y = f(xs[i]!);
    if (out) out.push(y);
    else if (y !== xs[i]) out = [...xs.slice(0, i), y];
  }
  return out ?? xs;
}

/** Code-unit order, as Array.prototype.sort() with no comparator uses. */
function isSorted(xs: readonly string[]): boolean {
  for (let i = 1; i < xs.length; i++) if (xs[i - 1]! > xs[i]!) return false;
  return true;
}
