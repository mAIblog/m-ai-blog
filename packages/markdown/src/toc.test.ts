import { describe, expect, it } from 'vite-plus/test';
import { nestToc } from './toc.ts';

describe('nestToc', () => {
  it('nests headings under the previous shallower heading', () => {
    const tree = nestToc([
      { level: 2, id: 'a', text: 'A' },
      { level: 3, id: 'a1', text: 'A1' },
      { level: 3, id: 'a2', text: 'A2' },
      { level: 2, id: 'b', text: 'B' },
      { level: 1, id: 'c', text: 'C' },
      { level: 3, id: 'c1', text: 'C1' },
    ]);
    expect(tree.map((n) => [n.id, n.children.map((c) => c.id)])).toEqual([
      ['a', ['a1', 'a2']],
      ['b', []],
      ['c', ['c1']],
    ]);
  });

  it('keeps a leading deeper heading at the top level', () => {
    expect(
      nestToc([
        { level: 3, id: 'x', text: 'X' },
        { level: 2, id: 'y', text: 'Y' },
      ]).map((n) => n.id),
    ).toEqual(['x', 'y']);
  });
});
