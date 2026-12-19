// @vitest-environment jsdom
/// <reference lib="dom" />
// P1 criterion 7: a generated 500-object / 10,000-attribute model. Budgets are the spec's (open < 3 s; a sync must fit
// the 500 ms edit budget); shared CI runners are slower and noisy, so CI allows 2x (soft threshold). Every
// measurement is appended as a JSON line to $STC_PERF_LOG when set; CI uploads it, which records the trend.
import './dom.js';
import { appendFileSync } from 'node:fs';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { applyText, physicalizeText } from '@stc/core';
import { App, type HostToCanvas, type StateMessage } from '@stc/canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { buildState } from '../src/session.js';
import { session } from './fake.js';

afterEach(cleanup);

/** 500 objects x 20 attributes, physicalized: the P1 target size. */
function bigModel(): string {
  const empty = JSON.stringify({
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.0',
    model: { id: 'big', name: 'Big' },
    settings: {},
    imports: [],
    vvls: [],
    objects: [],
    relationships: [],
    physical: [],
    diagrams: [],
  });
  const ops = Array.from({ length: 500 }, (_, o) => [
    { op: 'addObject', name: `Entity ${o}`, layers: ['logical'] },
    ...Array.from({ length: 20 }, (_, a) => ({ op: 'addAttribute', objectId: `obj_entity_${o}`, name: `Field ${a}`, logicalType: 'string' })),
  ]).flat();
  const r = applyText('model', empty, ops);
  if (!r.ok) throw new Error(r.errors[0]!.message);
  const p = physicalizeText(r.text);
  if (!p.ok) throw new Error(p.errors[0]!.message);
  return p.text;
}

const text = bigModel();
const slack = process.env.CI ? 2 : 1;

/** Logs a measurement, appends it to $STC_PERF_LOG (JSON lines) and checks it against the (soft in CI) budget. */
function record(metric: string, ms: number, budget: number, extra: Record<string, number> = {}): void {
  const line = { metric, ms: Math.round(ms), budget, ...extra };
  console.log(JSON.stringify(line));
  if (process.env.STC_PERF_LOG) appendFileSync(process.env.STC_PERF_LOG, `${JSON.stringify(line)}\n`);
  expect(ms).toBeLessThan(budget * slack);
}

const time = async (f: () => unknown): Promise<number> => {
  const t = performance.now();
  await f();
  return performance.now() - t;
};

describe('P1 performance budget (500 objects, 10,000 attributes)', () => {
  it('host: opens in under 3 s and turns an op batch into posted state in under 500 ms', async () => {
    record('host.open', await time(() => buildState(text, 1)), 3000, { mb: Math.round(text.length / 1e5) / 10 });
    const { doc, posted, s } = session(text);
    const sync = await time(() =>
      s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addAttribute', objectId: 'obj_entity_0', name: 'Extra', logicalType: 'string' }] as never }),
    );
    expect(doc.edits).toBe(1);
    expect((posted[0] as StateMessage).doc?.objects).toHaveLength(500);
    record('host.sync', sync, 500);
  }, 60_000);

  it('canvas: first render of the state within the open budget, and a pan step at interactive speed', async () => {
    // A 1600x1000 viewport for the flow; every other element keeps the stubbed size.
    const size = Object.getOwnPropertyDescriptors(HTMLElement.prototype);
    const big = (w: number, fallback: PropertyDescriptor) =>
      function (this: HTMLElement) {
        return this.classList.contains('react-flow') ? w : (fallback.get!.call(this) as number);
      };
    Object.defineProperties(HTMLElement.prototype, {
      offsetWidth: { get: big(1600, size.offsetWidth!), configurable: true },
      offsetHeight: { get: big(1000, size.offsetHeight!), configurable: true },
    });
    try {
      let send: (m: HostToCanvas) => void = () => {};
      const view = render(createElement(App, { host: { post: () => {} }, subscribe: (l) => ((send = l), () => {}) }));
      const state = buildState(text, 1);
      const first = await time(() => act(() => send(state)));
      const nodes = view.container.querySelectorAll('.react-flow__node').length;
      const rows = view.container.querySelectorAll('.stc-row').length;
      expect(nodes).toBeGreaterThan(0);
      record('canvas.render', first, 3000, { nodes, rows });

      // An edit's state: host sync plus the re-render is the edit-to-canvas time (500 ms budget, spec AC3).
      const { s, posted } = session(text);
      await s.receive({ type: 'ops', baseVersion: 1, ops: [{ op: 'addAttribute', objectId: 'obj_entity_0', name: 'Extra', logicalType: 'string' }] as never });
      // The median of five updates, alternating the edited and the original state (adding, then removing, the row),
      // so one slow tick on a shared runner does not decide it.
      const updates: number[] = [];
      for (let i = 0; i < 5; i++) {
        updates.push(await time(() => act(() => send(i % 2 ? state : posted[0]!))));
        expect(view.container.querySelectorAll('.stc-row').length).toBe(i % 2 ? rows : rows + 1);
      }
      record('canvas.update', updates.sort((a, b) => a - b)[2]!, 500);

      // Pan: a pane drag through d3-zoom's mouse events, ten steps; the budget is per step (~20 frames/s).
      const pane = view.container.querySelector<HTMLElement>('.react-flow__pane')!;
      const fire = (type: string, x: number) => {
        const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 800 + x, clientY: 500 });
        Object.defineProperty(e, 'view', { value: window });
        pane.dispatchEvent(e);
      };
      const before = view.container.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform;
      act(() => fire('mousedown', 0));
      const steps = 10;
      const pan = await time(() => {
        for (let i = 1; i <= steps; i++) act(() => fire('mousemove', -40 * i));
      });
      act(() => fire('mouseup', -40 * steps));
      expect(view.container.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform).not.toBe(before);
      record('canvas.panStep', pan / steps, 50, { nodes: view.container.querySelectorAll('.react-flow__node').length });
    } finally {
      Object.defineProperties(HTMLElement.prototype, size);
    }
  }, 60_000);
});
