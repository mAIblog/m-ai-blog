import type { TocItem } from './types.ts';

export interface TocNode extends TocItem {
  children: TocNode[];
}

/** Nests a flat toc: each heading goes under the closest preceding heading of a smaller level. */
export function nestToc(items: readonly TocItem[]): TocNode[] {
  const root: TocNode[] = [];
  const stack: TocNode[] = [];
  for (const item of items) {
    const node: TocNode = { ...item, children: [] };
    while (stack.length > 0 && stack.at(-1)!.level >= node.level) stack.pop();
    (stack.at(-1)?.children ?? root).push(node);
    stack.push(node);
  }
  return root;
}
