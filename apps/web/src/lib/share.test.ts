import { describe, expect, it } from 'vite-plus/test';
import {
  fediverseShareUrl,
  normalizeInstance,
  shareableUrl,
  sharePlacement,
  shareUrl,
} from './share.ts';

const page = { url: 'https://blog.example/@alice/hello?lang=en', title: 'Hello & 日本語' };

describe('shareUrl', () => {
  it('prefills each compose screen with the title and an encoded URL', () => {
    const x = new URL(shareUrl('x', page));
    expect(x.origin + x.pathname).toBe('https://x.com/intent/post');
    expect(x.searchParams.get('url')).toBe(page.url);
    expect(x.searchParams.get('text')).toBe(page.title);

    const bsky = new URL(shareUrl('bluesky', page));
    expect(bsky.origin + bsky.pathname).toBe('https://bsky.app/intent/compose');
    expect(bsky.searchParams.get('text')).toBe(`${page.title}\n${page.url}`);

    const hatena = new URL(shareUrl('hatena', page));
    expect(hatena.origin + hatena.pathname).toBe('https://b.hatena.ne.jp/add');
    expect(hatena.searchParams.get('mode')).toBe('confirm');
    expect(hatena.searchParams.get('url')).toBe(page.url);
    expect(hatena.searchParams.get('title')).toBe(page.title);
  });

  it('shares only the URL while the title is unknown', () => {
    const untitled = { url: page.url, title: '' };
    expect(new URL(shareUrl('x', untitled)).searchParams.has('text')).toBe(false);
    expect(new URL(shareUrl('bluesky', untitled)).searchParams.get('text')).toBe(page.url);
  });
});

describe('normalizeInstance', () => {
  it('reduces what readers type to a bare host', () => {
    expect(normalizeInstance('misskey.io')).toBe('misskey.io');
    expect(normalizeInstance('  https://Mastodon.Social/  ')).toBe('mastodon.social');
    expect(normalizeInstance('@me@misskey.io')).toBe('misskey.io');
    expect(normalizeInstance('me@fedi.example:8443')).toBe('fedi.example:8443');
  });

  it('rejects anything that is not a host', () => {
    expect(normalizeInstance('')).toBeNull();
    expect(normalizeInstance('localhost')).toBeNull();
    expect(normalizeInstance('misskey.io/share')).toBeNull();
    expect(normalizeInstance('evil.example/path?x=1')).toBeNull();
    expect(normalizeInstance('javascript:alert(1)')).toBeNull();
    expect(normalizeInstance('two words.example')).toBeNull();
  });
});

describe('fediverseShareUrl', () => {
  it('opens /share on the server with the title and URL as the text', () => {
    const url = new URL(fediverseShareUrl('misskey.io', page));
    expect(url.origin + url.pathname).toBe('https://misskey.io/share');
    expect(url.searchParams.get('text')).toBe(`${page.title}\n${page.url}`);
  });
});

describe('sharePlacement', () => {
  it('leaves articles to place their own buttons', () => {
    expect(sharePlacement('/@alice/hello')).toBe('page');
    expect(sharePlacement('/@alice/hello/')).toBe('page');
  });

  it('adds them to the other public pages', () => {
    for (const path of [
      '/',
      '/@alice',
      '/@alice/topics/rust',
      '/topics/rust',
      '/search',
      '/terms',
      '/privacy',
      '/@alice/hello/revisions',
      '/@alice/remote/abc',
    ]) {
      expect(sharePlacement(path), path).toBe('layout');
    }
  });

  it('skips signed-in pages, forms and feeds', () => {
    for (const path of [
      '/login',
      '/signup',
      '/me',
      '/account',
      '/contact',
      '/@alice/contact',
      '/dashboard',
      '/dashboard/posts/1',
      '/admin/site',
      '/preview/token',
      '/@alice/feed.xml',
    ]) {
      expect(sharePlacement(path), path).toBe('none');
    }
  });
});

describe('shareableUrl', () => {
  it('keeps the query a page needs and drops tracking parameters', () => {
    const url = new URL(
      'https://blog.example/search?q=rust&utm_source=x&fbclid=1&theme-preview=t&page=2',
    );
    expect(shareableUrl(url)).toBe('https://blog.example/search?q=rust&page=2');
    expect(shareableUrl(new URL('https://blog.example/@alice'))).toBe(
      'https://blog.example/@alice',
    );
  });
});
