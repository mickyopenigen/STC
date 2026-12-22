// #216: React Flow lifts a selected box's edges above every other box by default, so their wide hit areas took the
// clicks meant for the next object. jsdom measures nothing and draws no edges, so this pins the prop that stops it.
import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { ReactFlowProps } from '@xyflow/react';
import { Canvas } from '../src/components/Canvas.js';
import { exampleModel, exampleRegistry } from './examples.js';

const seen = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  ReactFlow: (props: unknown) => {
    seen.props.push(props);
    return null;
  },
}));

it('edges never stack above the boxes they do not belong to', () => {
  const state = { type: 'state' as const, version: 1, doc: exampleModel('customer'), diagnostics: [], registry: exampleRegistry, physicalStale: false };
  render(<Canvas state={state} layer="logical" onLayerChange={() => {}} host={{ post: () => {} }} />);
  const props = seen.props.at(-1) as ReactFlowProps;
  expect(props.elevateEdgesOnSelect).toBe(false);
  expect((props.edges ?? []).every((e) => e.zIndex === undefined)).toBe(true);
});
