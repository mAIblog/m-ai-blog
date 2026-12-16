import { describe, expect, it } from 'vite-plus/test';
import { webAnalyticsBeaconConfig, webAnalyticsTokenFor } from './web-analytics.ts';

const env = { CF_WEB_ANALYTICS_TOKEN: ' abc123 ' };

describe('webAnalyticsTokenFor', () => {
  it('returns nothing when the token is not set', () => {
    expect(webAnalyticsTokenFor({}, '/')).toBeNull();
    expect(webAnalyticsTokenFor({ CF_WEB_ANALYTICS_TOKEN: '  ' }, '/')).toBeNull();
  });

  it('adds the beacon to public pages', () => {
    for (const path of ['/', '/@alice', '/@alice/hello', '/contact', '/privacy', '/terms']) {
      expect(webAnalyticsTokenFor(env, path)).toBe('abc123');
    }
  });

  it('leaves out previews, work screens and pages whose URL can carry a token', () => {
    for (const path of [
      '/preview/tok',
      '/dashboard',
      '/dashboard/agents/consent',
      '/admin/site',
      '/account',
      '/me',
      '/login',
      '/signup',
      '/forgot-password',
      '/reset-password',
    ]) {
      expect(webAnalyticsTokenFor(env, path)).toBeNull();
    }
  });

  it('matches whole path segments only', () => {
    expect(webAnalyticsTokenFor(env, '/@me')).toBe('abc123');
    expect(webAnalyticsTokenFor(env, '/meetup')).toBe('abc123');
  });
});

describe('webAnalyticsBeaconConfig', () => {
  it('builds the data-cf-beacon JSON', () => {
    expect(webAnalyticsBeaconConfig('abc123')).toBe('{"token":"abc123"}');
  });
});
