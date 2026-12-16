// Search engine helpers for public pages: structured data (JSON-LD), og:locale and robots
// directives. Pure functions; the server-only lookups live in seo-server.ts.
import type { PublicSite } from '@m-ai-blog/core';

/** The language of pages that do not carry their own (the UI is Japanese). */
export const SITE_LANGUAGE = 'ja';

/**
 * JSON for a <script type="application/ld+json"> element. Characters that could end the element
 * or start markup (<, >, &) and the JS line separators are written as Unicode escapes, so text
 * from posts (titles, topics...) can never close the script and inject HTML.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

// The usual region of a bare language for og:locale (Facebook expects ll_CC).
const DEFAULT_REGION: Record<string, string> = {
  ja: 'JP',
  en: 'US',
  zh: 'CN',
  ko: 'KR',
  fr: 'FR',
  de: 'DE',
  es: 'ES',
  it: 'IT',
  pt: 'BR',
  ru: 'RU',
};

/** og:locale for a BCP 47 tag: ja → ja_JP, en-GB → en_GB, zh-Hant-TW → zh_TW. */
export function ogLocale(locale: string): string {
  const parts = locale.split(/[-_]/);
  const language = (parts[0] ?? '').toLowerCase();
  const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p));
  if (region) return `${language}_${region.toUpperCase()}`;
  const fallback = DEFAULT_REGION[language];
  return fallback ? `${language}_${fallback}` : language;
}

const POST_PATH = /^\/@([^/]+)\/([^/]+)\/?$/;

/** handle and slug of a post page path (/@handle/slug), else null. */
export function postPathOf(pathname: string): { handle: string; slug: string } | null {
  const match = POST_PATH.exec(pathname);
  if (!match || pathname.endsWith('.xml')) return null;
  try {
    return { handle: decodeURIComponent(match[1]!), slug: decodeURIComponent(match[2]!) };
  } catch {
    return null;
  }
}

// Pages for one signed-in user and forms: nothing to find through a search engine.
const NOINDEX_EXACT = new Set([
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/account',
  '/me',
  // Site search results: thin, query-made pages (also Disallowed in robots.txt, design §4.3).
  '/search',
]);
const NOINDEX_PREFIX = ['/dashboard', '/admin', '/preview'];
// Revision history and diffs of a post repeat its text; the post itself is the page to index.
const REVISION_PATH = /^\/@[^/]+\/[^/]+\/(revisions|diff\/[^/]+)$/;

/**
 * The robots directive of a page (meta robots and X-Robots-Tag), or null to allow indexing.
 * A 404 is never indexed.
 */
export function robotsDirective(pathname: string, status = 200): string | null {
  if (status === 404) return 'noindex';
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (NOINDEX_EXACT.has(path)) return 'noindex';
  if (NOINDEX_PREFIX.some((p) => path === p || path.startsWith(`${p}/`))) {
    return 'noindex, nofollow';
  }
  if (REVISION_PATH.test(path)) return 'noindex';
  return null;
}

type JsonLd = Record<string, unknown>;

export interface JsonLdActor {
  name: string;
  url?: string | null;
  /** 'org' blogs are organizations; everyone else is a person. */
  kind?: string;
  /** Absolute URL of the blog's icon, when it has one. */
  image?: string | null;
}

const actorNode = (actor: JsonLdActor): JsonLd => ({
  '@type': actor.kind === 'org' ? 'Organization' : 'Person',
  name: actor.name,
  url: actor.url ?? undefined,
  image: actor.image ?? undefined,
});

export interface SiteRef {
  name: string;
  /** Absolute URL of the site top, with the trailing slash. */
  url: string;
  logoUrl?: string | null;
}

/** The site as structured data refers to it; without an uploaded logo, the built-in icon. */
export const siteRef = (site: Pick<PublicSite, 'name' | 'logoUrl'>, origin: string): SiteRef => ({
  name: site.name,
  url: new URL('/', origin).toString(),
  logoUrl: new URL(site.logoUrl ?? '/brand/apple-touch-icon.png', origin).toString(),
});

const publisherNode = (site: SiteRef): JsonLd => ({
  '@type': 'Organization',
  name: site.name,
  url: site.url,
  logo: site.logoUrl ? { '@type': 'ImageObject', url: site.logoUrl } : undefined,
});

/** WebSite for the site top, with a search action pointing at /search?q=. */
export function websiteJsonLd(site: SiteRef & { description?: string | null }): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${site.url}#website`,
    name: site.name,
    url: site.url,
    description: site.description ?? undefined,
    inLanguage: SITE_LANGUAGE,
    publisher: publisherNode(site),
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${new URL('/search', site.url).toString()}?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

export interface BlogJsonLdInput {
  site: SiteRef;
  title: string;
  url: string;
  description?: string | null;
  owner: JsonLdActor;
  imageUrl?: string | null;
  posts: Array<{ title: string; url: string; publishedAt?: string | null }>;
}

/** Blog and BreadcrumbList for a blog's top page, with the posts listed on it. */
export function blogJsonLd(input: BlogJsonLdInput): JsonLd {
  const owner = actorNode({ ...input.owner, url: input.owner.url ?? input.url });
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Blog',
        '@id': `${input.url}#blog`,
        name: input.title,
        url: input.url,
        description: input.description ?? undefined,
        image: input.imageUrl ?? undefined,
        author: owner,
        publisher: input.owner.kind === 'org' ? owner : publisherNode(input.site),
        isPartOf: { '@type': 'WebSite', '@id': `${input.site.url}#website` },
        blogPost: input.posts.map((p) => ({
          '@type': 'BlogPosting',
          headline: p.title,
          url: p.url,
          datePublished: p.publishedAt ?? undefined,
        })),
      },
      breadcrumbs([
        { name: input.site.name, url: input.site.url },
        { name: input.title, url: input.url },
      ]),
    ],
  };
}

export interface PostJsonLdInput {
  site: SiteRef;
  blog: { title: string; url: string };
  url: string;
  title: string;
  description?: string | null;
  datePublished?: string | null;
  dateModified?: string | null;
  /** The member who wrote an org post when shown, else the blog (person or org). */
  authors: JsonLdActor[];
  /** Org posts are published by the org, others by the site. */
  publisher?: JsonLdActor | null;
  imageUrl?: string | null;
  locale: string;
  topics: string[];
  /** The original article when this page is a translation (schema.org translationOfWork). */
  translationOf?: TranslationRef | null;
  /** Translations of this article when it is the original (schema.org workTranslation). */
  translations?: TranslationRef[];
}

export interface TranslationRef {
  url: string;
  locale: string;
}

const translationNode = (t: TranslationRef): JsonLd => ({
  '@type': 'BlogPosting',
  '@id': `${t.url}#article`,
  url: t.url,
  inLanguage: t.locale,
});

/** BlogPosting and BreadcrumbList for a post page. */
export function postJsonLd(input: PostJsonLdInput): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BlogPosting',
        '@id': `${input.url}#article`,
        headline: input.title,
        description: input.description ?? undefined,
        datePublished: input.datePublished ?? undefined,
        dateModified: input.dateModified ?? input.datePublished ?? undefined,
        author: input.authors.map(actorNode),
        publisher: input.publisher ? actorNode(input.publisher) : publisherNode(input.site),
        image: input.imageUrl ? [input.imageUrl] : undefined,
        mainEntityOfPage: { '@type': 'WebPage', '@id': input.url },
        url: input.url,
        inLanguage: input.locale,
        keywords: input.topics.length > 0 ? input.topics : undefined,
        translationOfWork: input.translationOf ? translationNode(input.translationOf) : undefined,
        workTranslation:
          input.translations && input.translations.length > 0
            ? input.translations.map(translationNode)
            : undefined,
        isPartOf: { '@type': 'Blog', '@id': `${input.blog.url}#blog`, name: input.blog.title },
      },
      breadcrumbs([
        { name: input.site.name, url: input.site.url },
        { name: input.blog.title, url: input.blog.url },
        { name: input.title, url: input.url },
      ]),
    ],
  };
}

function breadcrumbs(items: Array<{ name: string; url: string }>): JsonLd {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}
