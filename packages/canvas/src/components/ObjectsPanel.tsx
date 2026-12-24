// Side panel for several selected objects (#309): what can be set for all of them at once, each change one op batch.
import type { ModelDoc, ModelObject, ModelOpBatch, ObjectPhysicalization } from '@stc/schema';
import { patternOf, rootOf } from '@stc/core/query';
import { rolledInto, setHistory, setSupertype } from '../edit/ops.js';
import { objectFields, type FieldDef, type Options } from '../view/fields.js';
import type { ViewLayer } from '../view/graph.js';
import { Field, storedAs, supertypeOptions } from './PropertiesPanel.js';

/** A field for all the objects. When their values differ it shows none of them, and lists who has which. */
function SharedField({ def, labels, objects, valueOf, onCommit }: { def: FieldDef; labels: Options; objects: readonly ModelObject[]; valueOf(o: ModelObject): string | undefined; onCommit(v: unknown): void }) {
  const names = new Map<string | undefined, string[]>();
  for (const o of objects) names.set(valueOf(o), [...(names.get(valueOf(o)) ?? []), o.name]);
  return (
    <>
      <Field def={def} value={names.size > 1 ? 'Different values' : [...names.keys()][0]} onCommit={onCommit} />
      {names.size > 1 && (
        <ul className="stc-muted" aria-label={`${def.label} now`}>
          {[...names].map(([v, who]) => (
            <li key={v ?? ''}>
              {v === undefined ? def.unsetLabel : (labels.find(([x]) => x === v)?.[1] ?? v)}: {who.join(', ')}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ObjectsPanel({ doc, ids, emit, layer }: { doc: ModelDoc; ids: readonly string[]; emit(ops: ModelOpBatch): void; layer: ViewLayer }) {
  const objects = ids.flatMap((id) => doc.objects.find((o) => o.id === id) ?? []);
  // Only what every one of them may be a kind of.
  const allowed = objects.map((o) => new Set(supertypeOptions(doc, o.id).map(([id]) => id)));
  const names: Options = doc.objects.map((o) => [o.id, o.name] as const);
  const fields = objectFields(names.filter(([id]) => allowed.every((a) => a.has(id))));
  const supertype = fields.find((f) => f.key === 'supertype')!;
  const history = fields.find((f) => f.key === 'history')!;
  const shared = objects.every((o) => o.supertype === objects[0]?.supertype) ? doc.objects.find((o) => o.id === objects[0]?.supertype) : undefined;
  const root = shared && rootOf(shared, doc.objects);
  const pattern = root && patternOf(root, doc.objects);
  // A kind in its root's one table has no history of its own; one set there anyway can still be turned off.
  const follows = objects.filter((o) => rolledInto(doc, o) && !o.physicalization?.history);
  const own = objects.filter((o) => !follows.includes(o));
  return (
    <aside className="stc-panel" aria-label={`Properties of ${objects.length} objects`}>
      <h2>{objects.length} objects selected</h2>
      <ul aria-label="Selected objects">
        {objects.map((o) => (
          <li key={o.id}>{o.name}</li>
        ))}
      </ul>
      <p className="stc-muted">A change here applies to all of them. One undo takes it back.</p>
      <SharedField
        def={{ ...supertype, help: "Makes these objects kinds of another one, sharing its key. A selected object, or a kind of one, is not in the list." }}
        labels={names}
        objects={objects}
        valueOf={(o) => o.supertype}
        onCommit={(v) => emit(setSupertype(doc, ids, v as string | undefined).ops)}
      />
      {root && pattern?.startsWith('subtype.') && (
        <p className="stc-muted">
          {root.name} stores its kinds as {storedAs(pattern)}. Change it in {root.name}&apos;s settings.
        </p>
      )}
      {/* As in one object's panel, Conceptual leaves history out (#206). */}
      {layer !== 'conceptual' && own.length > 0 && (
        <SharedField
          def={history}
          labels={(history.kind as { options: Options }).options}
          objects={own}
          valueOf={(o) => o.physicalization?.history}
          onCommit={(v) => emit(setHistory(doc, own.map((o) => o.id), v as ObjectPhysicalization['history']))}
        />
      )}
      {layer !== 'conceptual' &&
        follows.map((o) => (
          <p key={o.id} className="stc-muted">
            {o.name} is stored in {rolledInto(doc, o)!.name}&apos;s table, so {rolledInto(doc, o)!.name}&apos;s Keep history setting decides for it.
          </p>
        ))}
    </aside>
  );
}
