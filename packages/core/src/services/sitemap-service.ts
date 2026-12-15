import type { Id } from '../domain.ts';
import { notFound } from '../errors.ts';
import type { TranslationGroupMember } from '../ports.ts';
import type { PublicPostRef } from '../repository.ts';
import {
  buildRobotsTxt,
  buildSitemapIndex,
  buildUrlset,
  SITEMAP_URL_LIMIT,
  type SitemapAlternate,
  type SitemapUrl,
} from '../sitemap.ts';
import type { ServiceContext } from './context.ts';

/** Rows read per query while building a sitemap file. */
const READ_CHUNK = 5_000;
/** Ids per IN (...) list: D1 binds at most 100 parameters. */
const ID_CHUNK = 100;

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * sitemap.xml and robots.txt. The sitemap lists the site top, each blog's top and every
 * delivered post (design §4: like feeds, a post is listed once its grace period is over, and
 * never while delivery is withheld). Translations carry hreflang alternates.
 */
export class SitemapService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  robots(baseUrl: string): string {
    return buildRobotsTxt(baseUrl);
  }

  /**
   * Without `page`: the whole sitemap, or a sitemap index of `?page=N` files when there are
   * more than `perFile` URLs. With `page`: that file (not_found when out of range).
   */
  async sitemap(baseUrl: string, page?: number, perFile = SITEMAP_URL_LIMIT): Promise<string> {
    const { repo } = this.#ctx;
    const [blogs, postCount] = await Promise.all([
      repo.listDeliveredBlogs(),
      repo.countDeliveredPosts(),
    ]);
    const siteModified = blogs.reduce<Date | undefined>(
      (max, b) => (!max || b.lastModified > max ? b.lastModified : max),
      undefined,
    );
    // URLs in order: the site top, the blogs, then the posts.
    const total = 1 + blogs.length + postCount;
    const files = Math.max(1, Math.ceil(total / perFile));
    if (page === undefined && files > 1) {
      return buildSitemapIndex(
        Array.from({ length: files }, (_, i) => ({
          loc: `${baseUrl}/sitemap.xml?page=${i + 1}`,
          ...(siteModified && { lastModified: siteModified }),
        })),
      );
    }
    const n = page ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > files) throw notFound('sitemap');
    const start = (n - 1) * perFile;
    const end = start + perFile;
    const urls: SitemapUrl[] = [];
    if (start === 0) {
      urls.push({ loc: `${baseUrl}/`, ...(siteModified && { lastModified: siteModified }) });
    }
    for (const blog of blogs.slice(Math.max(0, start - 1), Math.max(0, end - 1))) {
      urls.push({ loc: `${baseUrl}/@${blog.handle}`, lastModified: blog.lastModified });
    }
    const postStart = Math.max(0, start - 1 - blogs.length);
    const postEnd = Math.max(0, end - 1 - blogs.length);
    if (postEnd > postStart) {
      urls.push(...(await this.#postUrls(baseUrl, postStart, postEnd - postStart)));
    }
    return buildUrlset(urls);
  }

  async #postUrls(baseUrl: string, offset: number, count: number): Promise<SitemapUrl[]> {
    const { repo } = this.#ctx;
    const rows: PublicPostRef[] = [];
    for (let read = 0; read < count;) {
      const limit = Math.min(READ_CHUNK, count - read);
      const chunk = await repo.listPublicPostRefs({
        deliveredOnly: true,
        offset: offset + read,
        limit,
      });
      rows.push(...chunk);
      read += limit;
      if (chunk.length < limit) break;
    }
    const [external, groups] = await Promise.all([this.#externalCanonical(), this.#groups()]);
    const versions = await this.#languageVersions(rows, groups);

    const urls: SitemapUrl[] = [];
    for (const row of rows) {
      if (external.has(row.id)) continue;
      const group = versions.get(row.id);
      if (!group) {
        urls.push({ loc: `${baseUrl}${postPath(row)}`, lastModified: row.lastModified });
        continue;
      }
      const self = group.find((v) => v.ref.id === row.id);
      // Alternates name only versions this sitemap lists too.
      const listed = group.filter(
        (v) => v.ref.federationState === 'delivered' && !external.has(v.ref.id),
      );
      const alternates: SitemapAlternate[] = [];
      if (listed.length > 1) {
        for (const v of listed) alternates.push({ hreflang: v.locale, href: baseUrl + v.path });
        const source = listed.find((v) => v.source);
        if (source) alternates.push({ hreflang: 'x-default', href: baseUrl + source.path });
      }
      urls.push({
        loc: baseUrl + (self?.path ?? postPath(row)),
        lastModified: row.lastModified,
        ...(alternates.length > 0 && { alternates }),
      });
    }
    return urls;
  }

  async #externalCanonical(): Promise<Set<string>> {
    const port = this.#ctx.postMeta;
    if (!port?.externalCanonicalPostIds) return new Set();
    try {
      return new Set(await port.externalCanonicalPostIds());
    } catch (error) {
      console.error('canonical listing failed', error);
      return new Set();
    }
  }

  async #groups(): Promise<TranslationGroupMember[]> {
    const port = this.#ctx.translations;
    if (!port?.listGroups) return [];
    try {
      return await port.listGroups();
    } catch (error) {
      console.error('translation groups lookup failed', error);
      return [];
    }
  }

  /**
   * Published language versions of the rows' groups, with their paths as the post page links
   * them (apps/web post-page.ts): a translation is /@handle/<source slug>?lang=<locale> while
   * its source is published, otherwise its own slug. Groups with fewer than two published
   * versions are left out, as on the page.
   */
  async #languageVersions(
    rows: PublicPostRef[],
    groups: TranslationGroupMember[],
  ): Promise<Map<Id, LanguageVersion[]>> {
    const result = new Map<Id, LanguageVersion[]>();
    if (groups.length === 0) return result;
    const members = new Map<string, TranslationGroupMember[]>();
    const groupOf = new Map<Id, string>();
    for (const m of groups) {
      groupOf.set(m.postId, m.groupId);
      members.set(m.groupId, [...(members.get(m.groupId) ?? []), m]);
    }
    const refs = new Map<Id, PublicPostRef>(rows.map((r) => [r.id, r]));
    const touched = new Set(rows.flatMap((r) => groupOf.get(r.id) ?? []));
    const missing = [...touched]
      .flatMap((g) => members.get(g) ?? [])
      .map((m) => m.postId)
      .filter((id) => !refs.has(id));
    for (const ids of chunks(missing, ID_CHUNK)) {
      // Any published version counts for paths, delivered or not (as on the page).
      for (const ref of await this.#ctx.repo.listPublicPostRefs({
        postIds: ids,
        limit: ids.length,
      })) {
        refs.set(ref.id, ref);
      }
    }
    for (const groupId of touched) {
      const published = (members.get(groupId) ?? []).flatMap((m) => {
        const ref = refs.get(m.postId);
        return ref ? [{ ...m, ref }] : [];
      });
      if (published.length < 2) continue;
      const source = published.find((v) => v.source);
      const group = published.map((v) => ({
        locale: v.locale,
        source: v.source,
        ref: v.ref,
        path:
          source && !v.source
            ? `/@${v.ref.handle}/${encodeURIComponent(source.ref.slug)}?lang=${encodeURIComponent(v.locale)}`
            : postPath(v.ref),
      }));
      for (const v of group) result.set(v.ref.id, group);
    }
    return result;
  }
}

interface LanguageVersion {
  locale: string;
  source: boolean;
  ref: PublicPostRef;
  path: string;
}

const postPath = (ref: PublicPostRef): string => `/@${ref.handle}/${encodeURIComponent(ref.slug)}`;
