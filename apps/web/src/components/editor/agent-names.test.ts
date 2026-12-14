import { describe, expect, it, vi } from 'vite-plus/test';
import { AGENT_FALLBACK_NAME, createAgentNameResolver } from './agent-names.ts';

describe('createAgentNameResolver', () => {
  it('batches lookups from the same tick and caches the result', async () => {
    const fetchNames = vi.fn(async (ids: string[]) =>
      Object.fromEntries(ids.filter((id) => id === 'a').map((id) => [id, 'Claude'])),
    );
    const resolve = createAgentNameResolver(fetchNames);
    const [a, b] = await Promise.all([resolve('a'), resolve('b'), resolve('a')]);
    expect(a).toBe('Claude');
    expect(b).toBe(AGENT_FALLBACK_NAME);
    expect(fetchNames).toHaveBeenCalledTimes(1);
    expect(fetchNames).toHaveBeenCalledWith(['a', 'b']);
    expect(await resolve('a')).toBe('Claude');
    expect(fetchNames).toHaveBeenCalledTimes(1);
  });

  it('falls back to a generic name and retries later when the lookup fails', async () => {
    const fetchNames = vi
      .fn<(ids: string[]) => Promise<Record<string, string>>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ a: 'Claude' });
    const resolve = createAgentNameResolver(fetchNames);
    expect(await resolve('a')).toBe(AGENT_FALLBACK_NAME);
    expect(await resolve('a')).toBe('Claude');
  });
});
