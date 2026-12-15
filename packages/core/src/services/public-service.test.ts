import { describe, expect, it } from 'vite-plus/test';
import { tocEnabled } from './public-service.ts';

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
