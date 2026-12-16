import { describe, expect, it } from 'vite-plus/test';
import {
  blogJsonLd,
  ogLocale,
  postJsonLd,
  postPathOf,
  robotsDirective,
  serializeJsonLd,
  siteRef,
  websiteJsonLd,
} from './seo.ts';

const site = siteRef({ name: 'Example', logoUrl: null }, 'https://blog.test');

describe('serializeJsonLd', () => {
  it('cannot close the script element or start markup', () => {
    const data = { headline: '</script><script>alert(1)</script> & <!--', sep: 'a\u2028b\u2029c' };
    const json = serializeJsonLd(data);
    expect(json).not.toMatch(/[<>&\u2028\u2029]/);
    expect(json).toContain('\\u003c/script\\u003e');
    expect(json).toContain('\\u0026');
    expect(JSON.parse(json)).toEqual(data);
  });
});

describe('ogLocale', () => {
  it('maps BCP 47 tags to ll_CC', () => {
    expect(ogLocale('ja')).toBe('ja_JP');
    expect(ogLocale('en')).toBe('en_US');
    expect(ogLocale('en-GB')).toBe('en_GB');
    expect(ogLocale('zh-Hant-TW')).toBe('zh_TW');
    expect(ogLocale('eo')).toBe('eo');
  });
});

describe('postPathOf', () => {
  it('finds post pages only', () => {
    expect(postPathOf('/@alice/hello')).toEqual({ handle: 'alice', slug: 'hello' });
    expect(postPathOf('/@alice/hello/')).toEqual({ handle: 'alice', slug: 'hello' });
    expect(postPathOf('/@alice/%E3%81%82')).toEqual({ handle: 'alice', slug: 'あ' });
    expect(postPathOf('/@alice')).toBeNull();
    expect(postPathOf('/@alice/feed.xml')).toBeNull();
    expect(postPathOf('/@alice/hello/revisions')).toBeNull();
    expect(postPathOf('/@alice/%E0%A4%A')).toBeNull();
    expect(postPathOf('/login')).toBeNull();
  });
});

describe('robotsDirective', () => {
  it('keeps account pages, forms, dashboards, old revisions and 404s out of the index', () => {
    for (const path of ['/login', '/signup', '/forgot-password', '/reset-password', '/me']) {
      expect(robotsDirective(path)).toBe('noindex');
    }
    expect(robotsDirective('/account/')).toBe('noindex');
    expect(robotsDirective('/dashboard')).toBe('noindex, nofollow');
    expect(robotsDirective('/dashboard/posts/1')).toBe('noindex, nofollow');
    expect(robotsDirective('/admin/site')).toBe('noindex, nofollow');
    expect(robotsDirective('/preview/abc')).toBe('noindex, nofollow');
    expect(robotsDirective('/@alice/hello/revisions')).toBe('noindex');
    expect(robotsDirective('/@alice/hello/diff/1..2')).toBe('noindex');
    expect(robotsDirective('/@alice/hello', 404)).toBe('noindex');
    expect(robotsDirective('/search')).toBe('noindex');
  });

  it('lets public pages be indexed', () => {
    for (const path of [
      '/',
      '/@alice',
      '/@alice/hello',
      '/terms',
      '/contact',
      '/@alice/contact',
      '/topics/waku',
      '/@alice/topics/waku',
    ]) {
      expect(robotsDirective(path)).toBeNull();
    }
    expect(robotsDirective('/administrator')).toBeNull();
  });
});

describe('websiteJsonLd', () => {
  it('describes the site with a search action on /search', () => {
    const data = websiteJsonLd({ ...site, description: 'tagline' });
    expect(data).toMatchObject({
      '@type': 'WebSite',
      url: 'https://blog.test/',
      name: 'Example',
      description: 'tagline',
      publisher: { logo: { url: 'https://blog.test/brand/apple-touch-icon.png' } },
      potentialAction: {
        '@type': 'SearchAction',
        target: { urlTemplate: 'https://blog.test/search?q={search_term_string}' },
        'query-input': 'required name=search_term_string',
      },
    });
  });
});

describe('postJsonLd', () => {
  const base = {
    site,
    blog: { title: 'Alice Blog', url: 'https://blog.test/@alice' },
    url: 'https://blog.test/@alice/hello?lang=en',
    title: 'Hello',
    description: 'An excerpt',
    datePublished: '2026-01-01T00:00:00.000Z',
    authors: [{ name: 'Alice', url: 'https://blog.test/@alice', kind: 'user' }],
    imageUrl: 'https://blog.test/og/1.png',
    locale: 'en',
    topics: ['waku', 'seo'],
  };

  it('builds a BlogPosting and breadcrumbs', () => {
    const data = postJsonLd(base) as { '@graph': Array<Record<string, unknown>> };
    const [article, crumbs] = data['@graph'];
    expect(article).toMatchObject({
      '@type': 'BlogPosting',
      headline: 'Hello',
      description: 'An excerpt',
      datePublished: '2026-01-01T00:00:00.000Z',
      // Unchanged since the publish.
      dateModified: '2026-01-01T00:00:00.000Z',
      author: [{ '@type': 'Person', name: 'Alice', url: 'https://blog.test/@alice' }],
      publisher: { '@type': 'Organization', name: 'Example' },
      image: ['https://blog.test/og/1.png'],
      mainEntityOfPage: { '@type': 'WebPage', '@id': base.url },
      inLanguage: 'en',
      keywords: ['waku', 'seo'],
    });
    expect(crumbs).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, name: 'Example', item: 'https://blog.test/' },
        { position: 2, name: 'Alice Blog', item: 'https://blog.test/@alice' },
        { position: 3, name: 'Hello', item: base.url },
      ],
    });
  });

  it('links a translation to its original and the original to its translations', () => {
    const original = 'https://blog.test/@alice/hello';
    const translated = postJsonLd({
      ...base,
      translationOf: { url: original, locale: 'ja' },
    }) as { '@graph': Array<Record<string, unknown>> };
    expect(translated['@graph'][0]).toMatchObject({
      translationOfWork: {
        '@type': 'BlogPosting',
        '@id': `${original}#article`,
        url: original,
        inLanguage: 'ja',
      },
    });
    expect(JSON.parse(JSON.stringify(translated['@graph'][0]))).not.toHaveProperty(
      'workTranslation',
    );

    const source = postJsonLd({
      ...base,
      url: original,
      locale: 'ja',
      translations: [{ url: base.url, locale: 'en' }],
    }) as { '@graph': Array<Record<string, unknown>> };
    expect(source['@graph'][0]).toMatchObject({
      workTranslation: [{ '@type': 'BlogPosting', '@id': `${base.url}#article`, inLanguage: 'en' }],
    });
    expect(JSON.parse(JSON.stringify(source['@graph'][0]))).not.toHaveProperty('translationOfWork');
    // Without translations neither field is set.
    const plain = postJsonLd(base) as { '@graph': Array<Record<string, unknown>> };
    expect(JSON.parse(JSON.stringify(plain['@graph'][0]))).not.toHaveProperty('workTranslation');
  });

  it('lets an org publish its posts and leaves out empty fields', () => {
    const data = postJsonLd({
      ...base,
      description: null,
      topics: [],
      dateModified: '2026-02-01T00:00:00.000Z',
      publisher: { name: 'Org', url: 'https://blog.test/@org', kind: 'org' },
    }) as { '@graph': Array<Record<string, unknown>> };
    const article = data['@graph'][0]!;
    expect(article.publisher).toEqual({
      '@type': 'Organization',
      name: 'Org',
      url: 'https://blog.test/@org',
    });
    expect(article.dateModified).toBe('2026-02-01T00:00:00.000Z');
    expect(JSON.parse(serializeJsonLd(data))['@graph'][0]).not.toHaveProperty('keywords');
    expect(JSON.parse(serializeJsonLd(data))['@graph'][0]).not.toHaveProperty('description');
  });
});

describe('blogJsonLd', () => {
  it('describes a blog and its listed posts', () => {
    const data = blogJsonLd({
      site,
      title: 'Org Blog',
      url: 'https://blog.test/@org',
      description: null,
      owner: { name: 'Org', kind: 'org' },
      posts: [{ title: 'One', url: 'https://blog.test/@org/one', publishedAt: null }],
    }) as { '@graph': Array<Record<string, unknown>> };
    expect(data['@graph'][0]).toMatchObject({
      '@type': 'Blog',
      name: 'Org Blog',
      author: { '@type': 'Organization', name: 'Org', url: 'https://blog.test/@org' },
      publisher: { '@type': 'Organization', name: 'Org' },
      blogPost: [{ '@type': 'BlogPosting', headline: 'One', url: 'https://blog.test/@org/one' }],
    });
  });

  it("uses the blog's icon as the image of its owner", () => {
    const data = blogJsonLd({
      site,
      title: 'Alice Blog',
      url: 'https://blog.test/@alice',
      owner: { name: 'Alice', image: 'https://blog.test/media/blogs/b/icon.png' },
      posts: [],
    }) as { '@graph': Array<Record<string, unknown>> };
    expect(data['@graph'][0]!.author).toEqual({
      '@type': 'Person',
      name: 'Alice',
      url: 'https://blog.test/@alice',
      image: 'https://blog.test/media/blogs/b/icon.png',
    });
  });
});
