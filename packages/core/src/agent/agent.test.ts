import { describe, expect, it } from 'vite-plus/test';
import { applySuggestion, locateText } from './apply-suggestion.ts';
import { extractLinks } from './link-check.ts';
import { DEFAULT_AGENT_POLICY, evaluateAgentPolicy, topicsOf } from './policy.ts';
import { parseAgentGrantProps } from './scopes.ts';

const policy = { ...DEFAULT_AGENT_POLICY, autoPublishEnabled: true, dailyLimit: 2 };

describe('evaluateAgentPolicy', () => {
  const input = { clientId: 'c1', topics: ['cloudflare'], publishedInLast24h: 0 };

  it('requires the blog to opt in', () => {
    expect(evaluateAgentPolicy(DEFAULT_AGENT_POLICY, input)).toMatchObject({ rule: 'disabled' });
    expect(evaluateAgentPolicy(policy, input)).toEqual({ allowed: true });
  });

  it('enforces the 24h quota and the client allow-list', () => {
    expect(evaluateAgentPolicy(policy, { ...input, publishedInLast24h: 2 })).toMatchObject({
      rule: 'daily_limit',
    });
    expect(evaluateAgentPolicy({ ...policy, allowedClientIds: ['c2'] }, input)).toMatchObject({
      rule: 'client',
    });
  });

  it('requires every topic to be allowed (case-insensitive) when a list is set', () => {
    const limited = { ...policy, allowedTopics: ['Cloudflare', 'react'] };
    expect(evaluateAgentPolicy(limited, { ...input, topics: ['CLOUDFLARE'] }).allowed).toBe(true);
    expect(evaluateAgentPolicy(limited, { ...input, topics: ['cloudflare', 'php'] })).toMatchObject(
      { rule: 'topics' },
    );
    expect(evaluateAgentPolicy(limited, { ...input, topics: [] })).toMatchObject({
      rule: 'topics',
    });
    expect(
      evaluateAgentPolicy({ ...policy, allowedTopics: [] }, { ...input, topics: [] }).allowed,
    ).toBe(true);
  });

  it('reads topics from frontmatter', () => {
    expect(topicsOf({ topics: ['a', 1, 'b'] })).toEqual(['a', 'b']);
    expect(topicsOf(null)).toEqual([]);
  });
});

describe('applySuggestion', () => {
  const patch = { rangeStart: 6, rangeEnd: 11, replacement: 'there', originalText: 'world' };

  it('splices the range on the same revision', () => {
    expect(applySuggestion('hello world!', patch, { sameRevision: true })).toBe('hello there!');
  });

  it('follows the original text when the head moved', () => {
    expect(applySuggestion('oh, hello world!', patch, { sameRevision: false })).toBe(
      'oh, hello there!',
    );
  });

  it('refuses when the text is gone or ambiguous', () => {
    expect(() => applySuggestion('hello moon', patch, { sameRevision: false })).toThrow(
      /no longer/,
    );
    expect(() => applySuggestion('world, world', patch, { sameRevision: false })).toThrow();
  });

  it('locates unique text or the given occurrence', () => {
    expect(locateText('a b a', 'b')).toEqual({ rangeStart: 2, rangeEnd: 3 });
    expect(() => locateText('a b a', 'a')).toThrow(/occurs 2 times/);
    expect(locateText('a b a', 'a', 2)).toEqual({ rangeStart: 4, rangeEnd: 5 });
    expect(() => locateText('a', 'z')).toThrow(/not found/);
  });
});

describe('extractLinks', () => {
  it('finds links and images outside code fences', () => {
    const md = [
      '![img](/media/a.png)',
      '```',
      '[skip](/x)',
      '```',
      'see [doc](https://e.x "t")',
    ].join('\n');
    expect(extractLinks(md)).toEqual([
      { url: '/media/a.png', image: true, line: 1 },
      { url: 'https://e.x', image: false, line: 5 },
    ]);
  });
});

describe('parseAgentGrantProps', () => {
  it('validates the grant shape and drops unknown scopes', () => {
    expect(
      parseAgentGrantProps({
        userId: 'u',
        clientId: 'c',
        blogIds: ['b'],
        scopes: ['posts:read', 'x'],
      }),
    ).toEqual({ userId: 'u', clientId: 'c', blogIds: ['b'], scopes: ['posts:read'] });
    expect(parseAgentGrantProps({ userId: 'u', blogIds: [], scopes: [] })).toBeNull();
    expect(parseAgentGrantProps(null)).toBeNull();
  });
});
