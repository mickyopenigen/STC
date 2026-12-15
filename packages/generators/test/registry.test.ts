import { describe, expect, it } from 'vitest';
import { builtinTargets, createTargetRegistry, type CompileTarget } from '../src/index.js';

const target = (id: string): CompileTarget => ({ id, kind: 'ddl', version: '1', optionsSchema: {}, compile: () => [] });

describe('createTargetRegistry', () => {
  it('looks targets up by id and lists them sorted', () => {
    const reg = createTargetRegistry([target('b'), target('a')]);
    expect(reg.get('a')?.id).toBe('a');
    expect(reg.get('missing')).toBeUndefined();
    expect(reg.list().map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('rejects duplicate ids', () => {
    expect(() => createTargetRegistry([target('a'), target('a')])).toThrow(/Duplicate/);
  });

  it('accepts the built-ins', () => {
    expect(createTargetRegistry(builtinTargets).list()).toHaveLength(builtinTargets.length);
  });
});
