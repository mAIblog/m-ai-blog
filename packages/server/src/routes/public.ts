import { Hono } from 'hono';
import { parseQuery } from '../http.ts';
import { feedQuery, pageQuery, sitemapQuery } from '../schemas.ts';
import type { AppEnv } from '../types.ts';

// Handles are addressed as "@handle" in public URLs.
const HANDLE = ':handle{@[A-Za-z0-9_]+}';
const stripAt = (handle: string): string => handle.slice(1);

export const publicApiRoutes = new Hono<AppEnv>()
  .get(`/${HANDLE}`, async (c) => {
    const page = parseQuery(c, pageQuery);
    return c.json(await c.var.services.public.getProfile(stripAt(c.req.param('handle')), page));
  })
  .get(`/${HANDLE}/:slug`, async (c) =>
    c.json(
      await c.var.services.public.getPost(stripAt(c.req.param('handle')), c.req.param('slug')),
    ),
  );

const FEED_CACHE = 'public, max-age=300';

const feedResponse = (xml: string, format: 'rss' | 'atom'): Response =>
  new Response(xml, {
    headers: {
      'Content-Type':
        format === 'atom'
          ? 'application/atom+xml; charset=utf-8'
          : 'application/rss+xml; charset=utf-8',
      'Cache-Control': FEED_CACHE,
    },
  });

// Crawlers fetch these often; an hour of staleness only delays a new post's listing.
const SITEMAP_CACHE = 'public, max-age=3600';
const ROBOTS_CACHE = 'public, max-age=86400';

export const feedRoutes = new Hono<AppEnv>()
  .get('/sitemap.xml', async (c) => {
    const { page } = parseQuery(c, sitemapQuery);
    const origin = new URL(c.req.url).origin;
    const xml = await c.var.services.sitemap.sitemap(origin, page);
    return new Response(xml, {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': SITEMAP_CACHE },
    });
  })
  .get('/robots.txt', (c) => {
    const origin = new URL(c.req.url).origin;
    return new Response(c.var.services.sitemap.robots(origin), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': ROBOTS_CACHE },
    });
  })
  .get('/feed.xml', async (c) => {
    const { format } = parseQuery(c, feedQuery);
    const origin = new URL(c.req.url).origin;
    return feedResponse(await c.var.services.public.instanceFeed(origin, format), format);
  })
  .get(`/${HANDLE}/feed.xml`, async (c) => {
    const { format } = parseQuery(c, feedQuery);
    const origin = new URL(c.req.url).origin;
    const xml = await c.var.services.public.blogFeed(
      origin,
      stripAt(c.req.param('handle')),
      format,
    );
    return feedResponse(xml, format);
  });
