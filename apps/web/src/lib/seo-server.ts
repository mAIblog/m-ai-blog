// Server-only SEO lookups for the root and layout (RSC). Do not import from client components.
import type { PublicSite } from '@m-ai-blog/core';
import { cache } from 'react';
import { loadPublicPost } from './post-page.ts';
import { postPathOf, SITE_LANGUAGE } from './seo.ts';
import { getServices, requestUrl } from './site-server.ts';

/** The site settings, read once per request. */
export const siteSettings = cache((): Promise<PublicSite> => getServices().site.getSite());

/**
 * The language of the requested page for <html lang> and og:locale: the shown language version
 * of a post (?lang= or a translation's own slug), else the site language.
 */
export const documentLanguage = cache(async (): Promise<string> => {
  const url = requestUrl();
  const target = postPathOf(url.pathname);
  if (!target) return SITE_LANGUAGE;
  try {
    const loaded = await loadPublicPost(target.handle, target.slug, url.searchParams.get('lang'));
    return loaded?.languages.find((l) => l.current)?.locale ?? SITE_LANGUAGE;
  } catch (error) {
    // The page itself reports the failure; the document keeps the site language.
    console.error('document language lookup failed', error);
    return SITE_LANGUAGE;
  }
});
