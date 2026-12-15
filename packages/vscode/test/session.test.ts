import { applyText, attachRanges } from '@stc/core';
import type { StateMessage } from '@stc/canvas';
import { describe, expect, it } from 'vitest';
import { buildState, minimalEdit } from '../src/session.js';
import { exampleText, session } from './fake.js';

const REFERENCE = 'reference/reference.model.json';
const addLoan = [
  { op: 'addObject', name: 'Loan', layers: ['logical'] },
  { op: 'addAttribute', objectId: 'obj_loan', name: 'Loan Number', logicalType: 'string' },
];

describe('canvas protocol (host side)', () => {
  it('answers ready with state for the current version', async () => {
    const { posted, s } = session(exampleText(REFERENCE));
    await s.receive({ type: 'ready' });
    const state = posted[0] as StateMessage;
    expect(state).toMatchObject({ type: 'state', version: 1, physicalStale: false });
    expect(state.doc?.model.id).toBe('reference');
    expect(state.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('applies one batch as one edit (one undo step), saves it, and matches stc apply byte for byte', async () => {
    const text = exampleText(REFERENCE);
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    const expected = applyText('model', text, addLoan);
    expect(expected.ok && doc.text === expected.text).toBe(true);
    expect([doc.edits, doc.saves, doc.undoStack.length]).toEqual([1, 1, 1]);
    expect(posted).toHaveLength(1);
    expect((posted[0] as StateMessage).version).toBe(2);
    expect((posted[0] as StateMessage).doc?.objects.map((o) => o.id)).toContain('obj_loan');
    doc.undo();
    expect(doc.text).toBe(text);
  });

  it('rejects a stale baseVersion without editing, then sends fresh state', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    doc.set(doc.text); // someone else edited: version 2
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    expect(doc.edits).toBe(0);
    expect(posted.map((m) => m.type)).toEqual(['rejected', 'state']);
    expect(posted[0]).toEqual({ type: 'rejected', baseVersion: 1, diagnostics: [] });
    expect((posted[1] as StateMessage).version).toBe(2);
  });

  it('runs batches in order, so a second batch on the same base version is stale', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    const first = s.receive({ type: 'ops', baseVersion: 1, ops: addLoan.slice(0, 1) as never });
    const second = s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addObject', name: 'Fee', layers: ['logical'] }] as never });
    await Promise.all([first, second]);
    expect(doc.edits).toBe(1);
    expect(posted.map((m) => m.type)).toEqual(['state', 'rejected', 'state']);
  });

  it('rejects a batch core refuses, leaving the text untouched', async () => {
    const text = exampleText(REFERENCE);
    const { doc, posted, s } = session(text);
    await s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addAttribute', objectId: 'obj_missing', name: 'X', logicalType: 'string' }] as never });
    expect(doc.text).toBe(text);
    expect(doc.edits).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.type).toBe('rejected');
    expect(posted[0]!.diagnostics.length).toBeGreaterThan(0);
  });

  it('skips its own echo but re-posts on external changes', async () => {
    const { doc, posted, s } = session(exampleText(REFERENCE));
    await s.receive({ type: 'ops', baseVersion: 1, ops: addLoan as never });
    await s.refresh();
    expect(posted).toHaveLength(1);
    doc.undo(); // VS Code undo, or a checkout: the text changes underneath the canvas
    await s.refresh();
    expect(posted).toHaveLength(2);
    expect((posted[1] as StateMessage).doc?.objects.map((o) => o.id)).not.toContain('obj_loan');
  });
});

// The extension maps state diagnostics to Problems ranges with attachRanges (src/extension.ts).
const problems = (text: string) => attachRanges(text, buildState(text, 1).diagnostics);

describe('diagnostic ranges', () => {
  it('puts invalid JSON on its line and disables editing (doc null)', () => {
    const text = '{\n  "a": 1,\n  oops\n}\n';
    expect(buildState(text, 3).doc).toBeNull();
    expect(problems(text)[0]!.range?.start.line).toBe(2);
  });

  it('puts a rule error on the line of the offending value', () => {
    const text = exampleText(REFERENCE).replace('"code": "GB"', '"code": "DE"');
    const dup = problems(text).find((d) => d.severity === 'error');
    expect(dup).toBeDefined();
    const lines = text.split('\n');
    const line = dup!.range!.start.line;
    expect(lines[line]).toContain('"code": "DE"');
    expect(lines.findIndex((l) => l.includes('"code": "DE"'))).toBeLessThan(line);
  });
});

describe('minimalEdit', () => {
  it.each([
    ['abc', 'abc'],
    ['abc', 'abXc'],
    ['abc', ''],
    ['', 'xyz'],
    ['aaaa', 'aa'],
    ['{"a":1}\n', '{"a":1,"b":2}\n'],
  ])('%j -> %j', (a, b) => {
    const e = minimalEdit(a, b);
    expect(a.slice(0, e.start) + e.text + a.slice(e.end)).toBe(b);
    expect(e.end).toBeGreaterThanOrEqual(e.start);
  });
});
