import { describe, expect, it } from 'vite-plus/test';
import { createApp, isServerPath } from './app.ts';
import type { ServerEnv } from './env.ts';

const env = {} as ServerEnv;

describe('server app', () => {
  it('responds to /api/health', async () => {
    const res = await createApp().request('/api/health', {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('returns 501 for not-yet-implemented prefixes', async () => {
    const res = await createApp().request('/inbox', { method: 'POST' }, env);
    expect(res.status).toBe(501);
  });
});

describe('isServerPath', () => {
  it('matches owned prefixes on segment boundaries', () => {
    expect(isServerPath('/api/health')).toBe(true);
    expect(isServerPath('/api')).toBe(true);
    expect(isServerPath('/.well-known/webfinger')).toBe(true);
    expect(isServerPath('/users/alice')).toBe(true);
    expect(isServerPath('/apis')).toBe(false);
    expect(isServerPath('/')).toBe(false);
    expect(isServerPath('/login')).toBe(false);
  });
});
