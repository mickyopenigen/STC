import type { PatternDef } from '../engine.js';
import { objectTable } from './one-to-one.js';

export const scd2: PatternDef = {
  id: 'scd2',
  expand: (input, ctx) => (input.kind === 'object' ? [objectTable(input.object, input.path, ctx, 'scd2')] : []),
};
