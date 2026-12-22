// #209: a relationship as one plain sentence, in the panel's editor and on edge tooltips.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { applyText } from '@stc/core';
import type { ModelDoc, ModelOpBatch, Relationship } from '@stc/schema';
import { PropertiesPanel } from '../src/components/PropertiesPanel.js';
import { buildGraph } from '../src/view/graph.js';
import { landscapeGraph } from '../src/view/landscape.js';
import { countChoices, countFields, countOf, relationshipSentence, type Half, type SetCount } from '../src/view/sentence.js';
import { exampleModel, exampleRegistry } from './examples.js';

afterEach(cleanup);

type Fields = Pick<Relationship, 'cardinality' | 'fromOptional' | 'toOptional'>;
const FLAGS = [undefined, true, false];
const ALL: Fields[] = (['1:1', '1:N', 'M:N'] as const).flatMap((cardinality) =>
  FLAGS.flatMap((fromOptional) =>
    FLAGS.map((toOptional) => ({ cardinality, ...(fromOptional !== undefined ? { fromOptional } : {}), ...(toOptional !== undefined ? { toOptional } : {}) })),
  ),
);
const said = (r: Fields) => [countOf(r, 'has'), countOf(r, 'belongs')];

const product = exampleModel('product');
/** The product example (Account 1:N Loan) with the relationship's fields replaced. */
const withRel = (r: Partial<Relationship>): ModelDoc => {
  const { id, name, from, to } = product.relationships[0]!;
  return { ...product, relationships: [{ id, name, from, to, cardinality: '1:N', ...r }] };
};
function apply(doc: ModelDoc, ops: ModelOpBatch): ModelDoc {
  const r = applyText('model', JSON.stringify(doc), ops);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return JSON.parse(r.text) as ModelDoc;
}
function panel(doc: ModelDoc) {
  const posted: ModelOpBatch[] = [];
  render(<PropertiesPanel doc={doc} selection={{ kind: 'relationship', id: 'rel_account_loans' }} select={() => {}} emit={(ops) => void posted.push(ops)} />);
  return posted;
}
const LABEL: Record<Half, string> = { has: 'How many Loan each Account has', belongs: 'How many Account each Loan belongs to' };
const picker = (half: Half) => screen.getByLabelText(LABEL[half]) as HTMLSelectElement;

describe('relationshipSentence', () => {
  it.each([
    [{ cardinality: '1:N', fromOptional: true, toOptional: false }, 'Each A has zero or more B; each B belongs to exactly one A.'],
    [{ cardinality: '1:N', fromOptional: false, toOptional: true }, 'Each A has one or more B; each B belongs to at most one A.'],
    [{ cardinality: '1:1', fromOptional: true, toOptional: false }, 'Each A has at most one B; each B belongs to exactly one A.'],
    [{ cardinality: '1:1', fromOptional: false, toOptional: true }, 'Each A has exactly one B; each B belongs to at most one A.'],
    [{ cardinality: 'M:N', fromOptional: true, toOptional: false }, 'Each A has zero or more B; each B belongs to one or more A.'],
    [{ cardinality: 'M:N', fromOptional: false, toOptional: true }, 'Each A has one or more B; each B belongs to zero or more A.'],
    [{ cardinality: '1:1' }, 'Each A has one B; each B belongs to one A.'],
    [{ cardinality: '1:N' }, 'Each A has many B; each B belongs to one A.'],
    [{ cardinality: 'M:N' }, 'Each A has many B; each B belongs to many A.'],
  ] as [Fields, string][])('%j', (r, text) => expect(relationshipSentence(r, 'A', 'B')).toBe(text));

  it('says each of the 27 combinations differently', () => {
    expect(ALL).toHaveLength(27);
    expect(new Set(ALL.map((r) => relationshipSentence(r, 'A', 'B'))).size).toBe(27);
  });
});

describe('sentence editor', () => {
  it.each(ALL)('%j: opening writes nothing; every choice says what was picked, leaves the other half alone, and core accepts it', (r) => {
    const doc = withRel(r);
    for (const [half, other] of [['has', 'belongs'], ['belongs', 'has']] as const) {
      const offered = countChoices(r, half);
      const posted = panel(doc);
      expect([picker('has').value, picker('belongs').value]).toEqual(said(r));
      expect([...picker(half).options].map((o) => o.value)).toEqual(offered);
      expect(posted).toEqual([]);
      for (const c of offered.filter((x) => x !== countOf(r, half)) as SetCount[]) {
        fireEvent.change(picker(half), { target: { value: c } });
        const ops = posted.pop()!;
        expect(ops).toEqual([{ op: 'updateRelationship', id: 'rel_account_loans', set: countFields(r, half, c) }]);
        const after = apply(doc, ops).relationships[0]!;
        expect(countOf(after, half)).toBe(c);
        expect(countOf(after, other)).toBe(countOf(r, other));
        const flag = half === 'has' ? 'toOptional' : 'fromOptional';
        expect(after[flag]).toBe(r[flag]); // an unset one stays unset
      }
      cleanup();
    }
  });

  it('writes only the fields that change', () => {
    expect(countFields({ cardinality: '1:N' }, 'belongs', 'exactly one')).toEqual({ toOptional: false });
    expect(countFields({ cardinality: '1:N', fromOptional: true }, 'has', 'at most one')).toEqual({ cardinality: '1:1' });
    expect(countFields({ cardinality: '1:N', toOptional: true }, 'belongs', 'zero or more')).toEqual({ cardinality: 'M:N' });
    expect(countFields({ cardinality: 'M:N', toOptional: true }, 'belongs', 'exactly one')).toEqual({ cardinality: '1:N', toOptional: false });
  });

  it('every fully said sentence can be reached from a new, unset 1:N', () => {
    const seen = new Set<string>();
    const walk = (r: Fields) => {
      if (seen.has(JSON.stringify(said(r)))) return;
      seen.add(JSON.stringify(said(r)));
      for (const half of ['has', 'belongs'] as const)
        for (const c of countChoices(r, half)) if (c !== 'many' && c !== 'one') walk({ ...r, ...countFields(r, half, c) });
    };
    walk({ cardinality: '1:N' });
    for (const r of ALL.filter((x) => x.fromOptional !== undefined && x.toOptional !== undefined)) expect(seen).toContain(JSON.stringify(said(r)));
  });

  it('an unset count shows as such, and is not offered once set', () => {
    panel(withRel({}));
    expect([...picker('has').options].map((o) => o.text)).toEqual(['many (minimum not set)', 'zero or more', 'one or more', 'at most one', 'exactly one']);
    cleanup();
    panel(withRel({ fromOptional: true }));
    expect([...picker('has').options].map((o) => o.text)).toEqual(['zero or more', 'one or more', 'at most one', 'exactly one']);
  });

  it('leads the panel and replaces the Cardinality and optional fields', () => {
    panel(withRel({}));
    expect(screen.getByLabelText('Name').compareDocumentPosition(picker('has')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(screen.queryByLabelText('Cardinality')).toBeNull();
    expect(screen.queryByLabelText(/^(From|To) optional/)).toBeNull();
  });

  it('a self-relationship has two distinct pickers', () => {
    const doc = withRel({ from: 'obj_loan', to: 'obj_loan' });
    const posted = panel(doc);
    fireEvent.change(screen.getByLabelText('How many Loan each Loan belongs to'), { target: { value: 'at most one' } });
    fireEvent.change(screen.getByLabelText('How many Loan each Loan has'), { target: { value: 'zero or more' } });
    expect(posted.map((ops) => ops[0])).toEqual([
      { op: 'updateRelationship', id: 'rel_account_loans', set: { toOptional: true } },
      { op: 'updateRelationship', id: 'rel_account_loans', set: { fromOptional: true } },
    ]);
    expect(buildGraph(doc, 'conceptual').edges.concat(buildGraph(doc, 'logical').edges)[0]!.data.title).toContain('Each Loan has many Loan; each Loan belongs to one Loan.');
  });
});

describe('edge tooltips', () => {
  it('conceptual: the sentence alone; logical: the sentence, then the foreign key', () => {
    const doc = withRel({ fromOptional: true, toOptional: false });
    const sentence = 'Each Account has zero or more Loan; each Loan belongs to exactly one Account.';
    const conceptual = { ...doc, objects: doc.objects.map((o) => ({ ...o, layers: ['conceptual', 'logical'] })) } as ModelDoc;
    expect(buildGraph(conceptual, 'conceptual').edges[0]!.data.title).toBe(sentence);
    expect(buildGraph(doc, 'logical').edges[0]!.data.title).toBe(`${sentence}\nLoan holds the foreign key: Loan → Account via account_number`);
  });

  it('a registry link to an object of another model names both ends, on the diagram and in the landscape', () => {
    const doc = structuredClone(exampleModel('customer'));
    const link = exampleRegistry.links.find((l) => l.id === 'lnk_holds')!;
    const ref = [link.from, link.to].find((r) => !r.startsWith('customer:'))!;
    const object = exampleModel(ref.split(':')[0]!).objects.find((o) => o.id === ref.split(':')[1])!;
    doc.diagrams = [{ id: 'dgm_main', name: 'Main', nodes: [{ ref, x: 0, y: 0 }] }];
    const ghosts = [{ ref, object, path: 'x' }];
    const names = [link.from, link.to].map((r) => (r === ref ? object.name : doc.objects.find((o) => r.endsWith(`:${o.id}`))!.name)) as [string, string];
    const sentence = relationshipSentence(link, ...names);
    expect(buildGraph(doc, 'logical', { registry: exampleRegistry, ghosts }).edges.find((e) => e.id === link.id)!.data.title).toBe(sentence);
    expect(landscapeGraph(exampleRegistry, doc, ghosts).edges.find((e) => e.id === link.id)!.data.title).toBe(sentence);
  });
});
