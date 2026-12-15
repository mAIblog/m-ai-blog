import { describe, expect, it } from 'vite-plus/test';
import { pageOwnsOgImage } from './og-image.ts';

describe('pageOwnsOgImage', () => {
  it('lets post and blog pages draw their own image when the OGP Worker is bound', () => {
    expect(pageOwnsOgImage('/@alice/hello', true)).toBe(true);
    expect(pageOwnsOgImage('/@alice', true)).toBe(true);
  });

  it('keeps the site-wide image elsewhere and whenever the OGP Worker is missing', () => {
    expect(pageOwnsOgImage('/@alice/hello', false)).toBe(false);
    expect(pageOwnsOgImage('/@alice', false)).toBe(false);
    expect(pageOwnsOgImage('/', true)).toBe(false);
    expect(pageOwnsOgImage('/@alice/hello/revisions', true)).toBe(false);
    expect(pageOwnsOgImage('/@alice/remote/abc', true)).toBe(false);
    expect(pageOwnsOgImage('/@alice/feed.xml', true)).toBe(false);
  });
});
