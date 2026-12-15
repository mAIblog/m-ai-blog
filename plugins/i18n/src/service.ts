import {
  assertCanWritePost,
  DomainError,
  getBlogAccess,
  isDomainError,
  isReservedSlug,
  isValidSlug,
  loadBlog,
  type PostRecord,
  type Principal,
  type RevisionRecord,
  type TranslationGroupMember,
  type TranslationVersion,
} from '@m-ai-blog/core';
import type { PluginContext } from '@m-ai-blog/plugin-sdk';
import { localeSlugPart, normalizeLocale } from './locales.ts';
import type { I18nSettings } from './settings.ts';
import { I18nStore } from './store.ts';

export interface VersionView {
  postId: string;
  locale: string;
  source: boolean;
  slug: string;
  status: PostRecord['status'];
  title: string;
  published: boolean;
}

export interface TranslationOverview {
  postId: string;
  /** Explicit locale of the post; null means the instance default applies. */
  locale: string | null;
  effectiveLocale: string;
  translationGroupId: string | null;
  versions: VersionView[];
  locales: string[];
  defaultLocale: string;
}

export interface CreatedTranslation {
  created: boolean;
  post: PostRecord;
  revision: RevisionRecord;
  locale: string;
  source: { post: PostRecord; revision: RevisionRecord; locale: string };
}

const invalidLocale = () =>
  new DomainError('validation', 'invalid locale', { field: 'locale', reason: 'invalid_locale' });

/** Translation groups: each language version is an ordinary post with its own revisions. */
export class I18nService {
  readonly #ctx: PluginContext<I18nSettings>;
  readonly store: I18nStore;

  constructor(ctx: PluginContext<I18nSettings>) {
    this.#ctx = ctx;
    this.store = new I18nStore(ctx.db);
  }

  get #repo() {
    return this.#ctx.services.context.repo;
  }

  async #settings(): Promise<{ defaultLocale: string; locales: string[] }> {
    const settings = await this.#ctx.settings();
    const defaultLocale = normalizeLocale(settings.defaultLocale) ?? 'ja';
    const locales = settings.locales.flatMap((l) => normalizeLocale(l) ?? []);
    return { defaultLocale, locales: [...new Set(locales)] };
  }

  async #acceptLocale(value: string): Promise<string> {
    const locale = normalizeLocale(value);
    if (!locale) throw invalidLocale();
    const { locales } = await this.#settings();
    if (locales.length > 0 && !locales.includes(locale)) {
      throw new DomainError('validation', 'this locale is not enabled', {
        field: 'locale',
        reason: 'locale_not_enabled',
      });
    }
    return locale;
  }

  async #writablePost(principal: Principal, postId: string): Promise<PostRecord> {
    const post = await this.#repo.getPost(postId);
    if (!post || post.deletedAt) throw new DomainError('not_found', 'post not found');
    const blog = await loadBlog(this.#repo, post.blogId);
    assertCanWritePost(await getBlogAccess(this.#repo, blog, principal.userId), post, principal);
    return post;
  }

  /** Language versions of a post's group (for the editor); needs draft access. */
  async overview(principal: Principal, postId: string): Promise<TranslationOverview> {
    await this.#ctx.services.posts.getPost(principal, postId, 'head');
    const settings = await this.#settings();
    const row = await this.store.get(postId);
    const versions: VersionView[] = [];
    if (row) {
      for (const member of await this.store.group(row.translationGroupId)) {
        const post = await this.#repo.getPost(member.postId);
        if (!post || post.deletedAt) continue;
        const head = post.headRevisionId ? await this.#repo.getRevision(post.headRevisionId) : null;
        versions.push({
          postId: post.id,
          locale: member.locale,
          source: member.postId === member.translationGroupId,
          slug: post.slug,
          status: post.status,
          title: head?.title ?? '',
          published: post.publishedRevisionId !== null,
        });
      }
    }
    return {
      postId,
      locale: row?.locale ?? null,
      effectiveLocale: row?.locale ?? settings.defaultLocale,
      translationGroupId: row?.translationGroupId ?? null,
      versions,
      ...settings,
    };
  }

  /** Sets the language of a post (joins no group; a source gets its group on first translation). */
  async setLocale(
    principal: Principal,
    postId: string,
    value: string,
  ): Promise<TranslationOverview> {
    const post = await this.#writablePost(principal, postId);
    const locale = await this.#acceptLocale(value);
    const row = await this.store.get(post.id);
    const ok = await this.store.put(
      {
        postId: post.id,
        blogId: post.blogId,
        locale,
        translationGroupId: row?.translationGroupId ?? post.id,
      },
      this.#ctx.services.context.clock.now().getTime(),
    );
    if (!ok) {
      throw new DomainError('conflict', 'another version already uses this locale', {
        reason: 'locale_taken',
      });
    }
    return this.overview(principal, post.id);
  }

  /**
   * Creates a draft translation of the post's source version: a new post in the same blog
   * whose first revision copies the source's head. Returns the existing version when the group
   * already has one in that locale.
   */
  async createTranslation(
    principal: Principal,
    postId: string,
    input: { locale: string; title?: string },
  ): Promise<CreatedTranslation> {
    const { posts, context } = this.#ctx.services;
    const locale = await this.#acceptLocale(input.locale);
    const given = await this.#repo.getPost(postId);
    if (!given || given.deletedAt) throw new DomainError('not_found', 'post not found');
    const givenRow = await this.store.get(given.id);
    const sourceId = givenRow?.translationGroupId ?? given.id;
    const source = await posts.getPost(principal, sourceId, 'head');
    const sourceRow = sourceId === given.id ? givenRow : await this.store.get(sourceId);
    const sourceLocale = sourceRow?.locale ?? (await this.#settings()).defaultLocale;
    if (sourceLocale === locale) {
      throw new DomainError('validation', 'the source post is already in this locale', {
        field: 'locale',
        reason: 'same_locale',
      });
    }

    const existing = (await this.store.group(sourceId)).find((row) => row.locale === locale);
    if (existing) {
      const found = await this.#repo.getPost(existing.postId);
      if (found && !found.deletedAt) {
        const current = await posts.getPost(principal, found.id, 'head');
        return { created: false, ...current, locale, source: { ...source, locale: sourceLocale } };
      }
      await this.store.remove(existing.postId);
    }

    const draft = await posts.createDraft(principal, {
      blogId: source.post.blogId,
      slug: await this.#translationSlug(source.post, locale),
      title: input.title ?? source.revision.title,
      bodyMd: source.revision.bodyMd,
      frontmatter: source.revision.frontmatterJson ?? undefined,
    });
    const now = context.clock.now().getTime();
    if (!sourceRow) {
      await this.store.put(
        {
          postId: sourceId,
          blogId: source.post.blogId,
          locale: sourceLocale,
          translationGroupId: sourceId,
        },
        now,
      );
    }
    const joined = await this.store.put(
      { postId: draft.post.id, blogId: draft.post.blogId, locale, translationGroupId: sourceId },
      now,
    );
    if (!joined) {
      throw new DomainError('conflict', 'another version already uses this locale', {
        reason: 'locale_taken',
      });
    }
    return { created: true, ...draft, locale, source: { ...source, locale: sourceLocale } };
  }

  /** "<source slug>-<locale>" when free, otherwise a generated slug. */
  async #translationSlug(source: PostRecord, locale: string): Promise<string | undefined> {
    const candidate = `${source.slug}-${localeSlugPart(locale)}`.slice(0, 100);
    if (!isValidSlug(candidate) || isReservedSlug(candidate)) return undefined;
    try {
      return (await this.#repo.getPostBySlug(source.blogId, candidate)) ? undefined : candidate;
    } catch (error) {
      if (isDomainError(error)) return undefined;
      throw error;
    }
  }

  /** Port for the sitemap: every member of every group with translations. */
  async listGroups(): Promise<TranslationGroupMember[]> {
    return (await this.store.groupsWithTranslations()).map((row) => ({
      postId: row.postId,
      locale: row.locale,
      source: row.postId === row.translationGroupId,
      groupId: row.translationGroupId,
    }));
  }

  /** Port for public pages: every version of the post's group. */
  async versionsOf(postId: string): Promise<TranslationVersion[]> {
    const row = await this.store.get(postId);
    if (!row) return [];
    const versions: TranslationVersion[] = [];
    for (const member of await this.store.group(row.translationGroupId)) {
      // Deleting a draft fires no hook, so deleted posts are filtered here.
      const post = await this.#repo.getPost(member.postId);
      if (!post || post.deletedAt) continue;
      versions.push({
        postId: member.postId,
        locale: member.locale,
        source: member.postId === member.translationGroupId,
      });
    }
    return versions.length < 2 ? [] : versions;
  }
}
