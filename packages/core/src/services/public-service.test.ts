import { describe, expect, it } from 'vite-plus/test';
import { publicTopics, tocEnabled } from './public-service.ts';

describe('tocEnabled', () => {
  it('is on unless the frontmatter says toc: false', () => {
    expect(tocEnabled(null)).toBe(true);
    expect(tocEnabled({ emoji: '📝' })).toBe(true);
    expect(tocEnabled({ toc: true })).toBe(true);
    expect(tocEnabled({ toc: 'false' })).toBe(true);
    expect(tocEnabled({ toc: false })).toBe(false);
  });

  it('reads frontmatter stored as a JSON string', () => {
    expect(tocEnabled('{"toc":false}')).toBe(false);
    expect(tocEnabled('not json')).toBe(true);
  });
});

describe('publicTopics', () => {
  it('keeps unique, non-empty string topics', () => {
    expect(publicTopics(null)).toEqual([]);
    expect(publicTopics({ topics: 'waku' })).toEqual([]);
    expect(publicTopics({ topics: [' waku ', 'seo', 'waku', '', 3, 'x'.repeat(65)] })).toEqual([
      'waku',
      'seo',
    ]);
    expect(publicTopics('{"topics":["a","b"]}')).toEqual(['a', 'b']);
    expect(publicTopics({ topics: Array.from({ length: 30 }, (_, i) => `t${i}`) })).toHaveLength(
      20,
    );
  });
});
