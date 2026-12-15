import {
  agentPrincipal,
  DomainError,
  isDomainError,
  isReservedSlug,
  isValidSlug,
  loadBlog,
  mediaPath,
  requireBlogCapability,
  sessionPrincipal,
  type AuditEntry,
  type PostRecord,
  type Principal,
} from '@m-ai-blog/core';
import type { PluginContext } from '@m-ai-blog/plugin-sdk';
import { FetchFailedError, type SafeFetcher } from './fetcher.ts';
import {
  findImages,
  mimeFromPath,
  rewriteImages,
  sniffImageMime,
  type ImageRef,
} from './images.ts';
import type { ZennImportSettings } from './settings.ts';
import { normalizeSlug, planSlugs, type SlugPlan } from './slug.ts';
import { parseGithubUrl } from './sources/github.ts';
import { parseArticleFile, parseRepo, wantedRepoPath } from './sources/repo.ts';
import { fetchArticleBody, listUserArticles, ZENN_USERNAME_RE } from './sources/zenn-api.ts';
import {
  ImportStore,
  type CanonicalMode,
  type ItemRow,
  type JobOptions,
  type JobRow,
} from './store.ts';
import type { ImportWarning, SourceArticle, SourceKind } from './types.ts';
import { readArchive, type ArchiveLimits } from './zip.ts';

/** Bodies fetched from the Zenn API per queue message. */
const FETCH_BATCH = 10;
/** Posts approved per request (each approval is several queries). */
export const APPROVE_BATCH = 10;
const MAX_TOPICS = 5;
const MAX_MARKDOWN_BYTES = 1024 * 1024;
const BLOB_PREFIX = 'plugins/zenn-import/';

export type PreviewSource =
  | { kind: 'github'; url: string; branch?: string | null; zennUsername?: string | null }
  | { kind: 'zip'; bytes: Uint8Array; filename: string; zennUsername?: string | null }
  | { kind: 'zenn'; username: string; confirmOwnArticles: boolean }
  | { kind: 'markdown'; text: string; filename: string; zennUsername?: string | null };

export interface RunSelection {
  index: number;
  /** Another slug for this article (e.g. when the Zenn slug is taken). */
  slug?: string | null;
  canonical?: CanonicalMode;
}

export interface RunInput {
  items: RunSelection[];
  /** Default for the selected articles (instance setting when absent). */
  canonical?: CanonicalMode;
  publishedAs?: JobOptions['publishedAs'];
}

export interface ItemView {
  index: number;
  kind: 'article' | 'book';
  slug: string;
  title: string;
  emoji: string | null;
  articleType: 'tech' | 'idea' | null;
  topics: string[];
  published: boolean;
  publishedAt: string | null;
  originalUrl: string | null;
  imageCount: number;
  warnings: ImportWarning[];
  status: ItemRow['status'];
  /** While previewing: the slug the article would get, and whether it collides. */
  slugPlan: SlugPlan | null;
  targetSlug: string | null;
  canonical: CanonicalMode | null;
  postId: string | null;
  postStatus: string | null;
  error: string | null;
}

export interface JobView {
  id: string;
  blogId: string;
  source: { kind: SourceKind; label: string };
  zennUsername: string | null;
  status: JobRow['status'];
  total: number;
  fetched: number;
  processed: number;
  counts: Record<string, number>;
  options: JobOptions;
  warnings: ImportWarning[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  defaults: { canonical: CanonicalMode };
  items: ItemView[];
}

export interface ApproveResult {
  postId: string;
  ok: boolean;
  reason?: string;
}

const conflict = (message: string, reason: string, details: Record<string, unknown> = {}) =>
  new DomainError('conflict', message, { reason, ...details });

const errorText = (error: unknown): string =>
  isDomainError(error) || error instanceof Error ? error.message : String(error);

function slugFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).at(-1) ?? filename;
  return base.replace(/\.(md|markdown)$/i, '') || 'article';
}

const countImages = (refs: ImageRef[]) => refs.filter((r) => r.kind !== 'external').length;

/** Zenn imports: preview, run (in the background), bulk approval and the post hooks. */
export class ZennImportService {
  readonly #ctx: PluginContext<ZennImportSettings>;
  readonly #fetcher: SafeFetcher;
  readonly store: ImportStore;

  constructor(ctx: PluginContext<ZennImportSettings>, fetcher: SafeFetcher) {
    this.#ctx = ctx;
    this.#fetcher = fetcher;
    this.store = new ImportStore(ctx.db);
  }

  get #repo() {
    return this.#ctx.services.context.repo;
  }

  #now(): number {
    return this.#ctx.services.context.clock.now().getTime();
  }

  async #audit(
    principal: Principal | null,
    entry: Omit<AuditEntry, 'actorUserId' | 'agentClientId'> & { actorUserId?: string | null },
  ): Promise<void> {
    await this.#repo.insertAudit({
      ...entry,
      actorUserId: entry.actorUserId ?? principal?.userId ?? null,
      agentClientId: principal?.via === 'agent' ? principal.agentClientId : null,
    });
  }

  async #assertCanWrite(principal: Principal, blogId: string): Promise<void> {
    const blog = await loadBlog(this.#repo, blogId);
    await requireBlogCapability(this.#repo, blog, principal, 'write');
  }

  async #ownJob(principal: Principal, jobId: string): Promise<JobRow> {
    const job = await this.store.getJob(jobId);
    if (!job || job.userId !== principal.userId || job.status === 'cancelled') {
      throw new DomainError('not_found', 'import not found');
    }
    // An agent only sees the imports it started itself (not another client's, nor the web UI's).
    if (principal.via === 'agent' && job.agentClientId !== principal.agentClientId) {
      throw new DomainError('not_found', 'import not found');
    }
    return job;
  }

  #limits(settings: ZennImportSettings): ArchiveLimits {
    const maxBytes = settings.maxArchiveMb * 1024 * 1024;
    return { maxBytes, maxFiles: settings.maxArchiveFiles, maxUncompressedBytes: maxBytes * 4 };
  }

  #principalOf(job: JobRow): Principal {
    // The import is counted once (zenn_import.run); the drafts, review requests and image
    // uploads it makes are marked as its batch so they do not count again in the agent quotas.
    return job.agentClientId
      ? agentPrincipal(job.userId, job.agentClientId, { batch: 'zenn_import' })
      : sessionPrincipal(job.userId);
  }

  // ---- preview ----

  /** Reads a source into a new import job (status preview, or fetching for Zenn usernames). */
  async preview(principal: Principal, blogId: string, source: PreviewSource): Promise<JobView> {
    const settings = await this.#ctx.settings();
    await this.#assertCanWrite(principal, blogId);
    if ((await this.store.activeJobs(principal.userId)).length > 0) {
      throw conflict('another import of yours is still running', 'import_in_progress');
    }
    // One preview per user: a new one replaces the previous.
    for (const old of await this.store.openPreviews(principal.userId)) await this.#discard(old);

    const jobId = crypto.randomUUID();
    const now = this.#now();
    const max = settings.maxArticles;
    const warnings: ImportWarning[] = [];
    let articles: SourceArticle[];
    let label: string;
    let zennUsername: string | null = null;
    let archive: Uint8Array | null = null;

    const username = (value: string | null | undefined): string | null => {
      const name = value?.trim().replace(/^@/, '') ?? '';
      if (!name) return null;
      if (!ZENN_USERNAME_RE.test(name)) {
        throw new DomainError('validation', 'invalid Zenn username', {
          reason: 'invalid_username',
        });
      }
      return name;
    };

    switch (source.kind) {
      case 'github':
      case 'zip': {
        zennUsername = username(source.zennUsername);
        if (source.kind === 'github') {
          const gh = parseGithubUrl(source.url, source.branch);
          label = gh.label;
          try {
            archive = (
              await this.#fetcher.get(gh.archiveUrl, {
                maxBytes: this.#limits(settings).maxBytes,
                accept: 'application/zip',
              })
            ).bytes;
          } catch (error) {
            if (error instanceof FetchFailedError && error.status === 404) {
              throw new DomainError(
                'validation',
                'the repository (or branch) was not found or is private',
                {
                  reason: 'github_not_found',
                },
              );
            }
            throw error;
          }
        } else {
          label = source.filename.slice(0, 200) || 'upload.zip';
          archive = source.bytes;
        }
        const files = readArchive(archive, this.#limits(settings), wantedRepoPath);
        articles = parseRepo(files, { username: zennUsername });
        if (articles.length === 0) {
          throw new DomainError('validation', 'no zenn-cli articles (articles/*.md) were found', {
            reason: 'not_zenn_repo',
          });
        }
        // Only keep the archive when some article refers to an image inside it.
        const needsArchive = articles.some((a) =>
          findImages(a.bodyMd ?? '').some((ref) => ref.kind === 'local'),
        );
        if (!needsArchive) archive = null;
        break;
      }
      case 'markdown': {
        zennUsername = username(source.zennUsername);
        if (new TextEncoder().encode(source.text).byteLength > MAX_MARKDOWN_BYTES) {
          throw new DomainError('payload_too_large', 'the Markdown file is too large');
        }
        label = source.filename.slice(0, 200) || 'article.md';
        const article = parseArticleFile(slugFromFilename(source.filename), source.text, {
          username: zennUsername,
        });
        if (findImages(article.bodyMd ?? '').some((ref) => ref.kind === 'local')) {
          article.warnings.push({
            code: 'image-local-missing',
            message:
              '/images/ の画像は Markdown だけでは取り込めません (元のパスのまま残します)。画像も取り込むには zip か GitHub を使ってください',
          });
        }
        articles = [article];
        break;
      }
      case 'zenn': {
        if (!settings.allowZennUsername) {
          throw new DomainError('forbidden', 'importing by Zenn username is turned off', {
            reason: 'zenn_username_disabled',
          });
        }
        if (source.confirmOwnArticles !== true) {
          throw new DomainError('validation', 'confirm that these are your own articles', {
            reason: 'consent_required',
          });
        }
        zennUsername = username(source.username);
        if (!zennUsername) {
          throw new DomainError('validation', 'enter a Zenn username', {
            reason: 'invalid_username',
          });
        }
        label = `zenn.dev/${zennUsername}`;
        const listed = await listUserArticles(this.#fetcher, zennUsername, max);
        articles = listed.articles;
        if (listed.truncated) {
          warnings.push({
            code: 'truncated',
            message: `記事が ${max} 件を超えるため、新しい順に ${max} 件だけを対象にしました`,
          });
        }
        warnings.push({
          code: 'books-not-listed',
          message: '本 (books) の取り込みにはまだ対応していないため、本は一覧に出しません',
        });
        break;
      }
    }

    const posts = articles.filter((a) => a.kind === 'article');
    if (posts.length > max) {
      warnings.push({
        code: 'truncated',
        message: `記事が ${max} 件を超えるため、新しい順に ${max} 件だけを対象にしました`,
      });
      const keep = new Set(posts.slice(0, max));
      articles = articles.filter((a) => a.kind === 'book' || keep.has(a));
    }
    if (source.kind !== 'zenn' && !zennUsername && articles.some((a) => a.published)) {
      warnings.push({
        code: 'canonical-unknown',
        message:
          'Zenn のユーザー名が指定されていないため、元記事の URL を作れません (canonical はこのブログになります)',
      });
    }

    let blobKey: string | null = null;
    if (archive) {
      const blobs = this.#ctx.services.context.blobs;
      if (blobs) {
        blobKey = `${BLOB_PREFIX}${jobId}.zip`;
        await blobs.put(blobKey, archive, { contentType: 'application/zip' });
      } else {
        warnings.push({
          code: 'no-blob-store',
          message: '画像の保存先 (R2) が設定されていないため、リポジトリ内の画像はコピーできません',
        });
      }
    }

    const fetching = articles.some((a) => a.kind === 'article' && a.bodyMd === null);
    await this.store.insertJob({
      id: jobId,
      userId: principal.userId,
      agentClientId: principal.via === 'agent' ? principal.agentClientId : null,
      blogId,
      sourceKind: source.kind,
      sourceLabel: label,
      zennUsername,
      status: fetching ? 'fetching' : 'preview',
      blobKey,
      total: articles.filter((a) => a.kind === 'article').length,
      fetched: articles.filter((a) => a.bodyMd !== null).length,
      processed: 0,
      options: { publishedAs: 'review' },
      warnings,
      error: null,
      createdAt: now,
    });
    await this.store.insertItems(
      jobId,
      articles.map((a) => ({ ...a, imageCount: countImages(findImages(a.bodyMd ?? '')) })),
    );
    await this.#audit(principal, {
      blogId,
      action: 'zenn_import.preview',
      targetType: 'zenn_import',
      targetId: jobId,
      metadata: {
        source: source.kind,
        label,
        articles: articles.filter((a) => a.kind === 'article').length,
        books: articles.filter((a) => a.kind === 'book').length,
        ...(zennUsername && { zennUsername }),
        // Importing by username can reach anybody's public articles: record the confirmation.
        ...(source.kind === 'zenn' && { confirmedOwnArticles: true }),
      },
    });
    if (fetching) await this.#ctx.jobs.enqueue('fetch', { jobId });
    return this.view(principal, jobId);
  }

  async #discard(job: JobRow): Promise<void> {
    if (job.blobKey) await this.#ctx.services.context.blobs?.delete(job.blobKey).catch(() => {});
    await this.store.deleteJob(job.id);
  }

  /** Drops a preview the user does not want (nothing was imported yet). */
  async discard(principal: Principal, jobId: string): Promise<void> {
    const job = await this.#ownJob(principal, jobId);
    if (job.status !== 'preview' && job.status !== 'fetching' && job.status !== 'failed') {
      throw new DomainError('invalid_state', 'only a preview can be discarded', {
        reason: 'not_preview',
      });
    }
    await this.#discard(job);
  }

  /** Queue job: fetch the next bodies of a Zenn-username preview. */
  async fetchBodies(jobId: string): Promise<void> {
    const job = await this.store.getJob(jobId);
    if (job?.status !== 'fetching') return;
    const batch = await this.store.nextItems(jobId, 'pending', FETCH_BATCH);
    for (const item of batch) {
      try {
        const fetched = await fetchArticleBody(this.#fetcher, item.slug);
        await this.store.updateItem(jobId, item.index, {
          bodyMd: fetched.bodyMd,
          imageCount: countImages(findImages(fetched.bodyMd ?? '')),
          topics: fetched.topics,
          ...(fetched.title && { title: fetched.title.slice(0, 200) }),
          warnings: [...item.warnings, ...fetched.warnings],
          status: 'ready',
        });
      } catch (error) {
        await this.store.updateItem(jobId, item.index, {
          status: 'failed',
          error: errorText(error),
        });
      }
    }
    const now = this.#now();
    await this.store.bumpCounter(jobId, 'fetched', batch.length, now);
    if ((await this.store.countItems(jobId, 'pending')) > 0) {
      await this.#ctx.jobs.enqueue('fetch', { jobId });
    } else {
      await this.store.setStatus(jobId, 'preview', ['fetching'], now);
    }
  }

  // ---- views ----

  async view(principal: Principal, jobId: string): Promise<JobView> {
    const job = await this.#ownJob(principal, jobId);
    return this.#view(job);
  }

  async #view(job: JobRow): Promise<JobView> {
    const settings = await this.#ctx.settings();
    const items = await this.store.listItems(job.id);
    const previewing = job.status === 'preview' || job.status === 'fetching';
    const articles = items.filter((i) => i.kind === 'article');
    const plans = previewing
      ? planSlugs(
          articles.map((i) => i.slug),
          await this.store.blogSlugs(job.blogId),
        )
      : [];
    const planOf = new Map(articles.map((item, i) => [item.index, plans[i] ?? null]));
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.status] = (counts[item.status] ?? 0) + 1;
    return {
      id: job.id,
      blogId: job.blogId,
      source: { kind: job.sourceKind, label: job.sourceLabel },
      zennUsername: job.zennUsername,
      status: job.status,
      total: job.total,
      fetched: job.fetched,
      processed: job.processed,
      counts,
      options: job.options,
      warnings: job.warnings,
      error: job.error,
      createdAt: new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString(),
      defaults: { canonical: settings.defaultCanonical },
      items: items.map((item) => ({
        index: item.index,
        kind: item.kind,
        slug: item.slug,
        title: item.title,
        emoji: item.emoji,
        articleType: item.articleType,
        topics: item.topics,
        published: item.published,
        publishedAt: item.publishedAt,
        originalUrl: item.originalUrl,
        imageCount: item.imageCount,
        warnings: item.warnings,
        status: item.status,
        slugPlan: planOf.get(item.index) ?? null,
        targetSlug: item.targetSlug,
        canonical: item.canonical,
        postId: item.postId,
        postStatus: item.postStatus,
        error: item.error,
      })),
    };
  }

  async listJobs(principal: Principal, blogId: string) {
    await this.#assertCanWrite(principal, blogId);
    const jobs = await this.store.listJobs(principal.userId, blogId);
    return jobs.map((job) => ({
      id: job.id,
      source: { kind: job.sourceKind, label: job.sourceLabel },
      status: job.status,
      total: job.total,
      processed: job.processed,
      createdAt: new Date(job.createdAt).toISOString(),
    }));
  }

  // ---- run ----

  /** Starts importing the selected articles (in the background, a few per queue message). */
  async run(principal: Principal, jobId: string, input: RunInput): Promise<JobView> {
    const settings = await this.#ctx.settings();
    const job = await this.#ownJob(principal, jobId);
    if (job.status === 'fetching') {
      throw new DomainError('invalid_state', 'the articles are still being fetched', {
        reason: 'still_fetching',
      });
    }
    if (job.status !== 'preview') {
      throw new DomainError('invalid_state', 'this import already ran', { reason: 'not_preview' });
    }
    await this.#assertCanWrite(principal, job.blogId);
    if ((await this.store.activeJobs(principal.userId)).length > 0) {
      throw conflict('another import of yours is still running', 'import_in_progress');
    }
    if (input.items.length === 0) {
      throw new DomainError('validation', 'select at least one article', { reason: 'empty' });
    }
    if (input.items.length > settings.maxArticles) {
      throw new DomainError('validation', `at most ${settings.maxArticles} articles at once`, {
        reason: 'too_many_articles',
      });
    }
    const items = await this.store.listItems(job.id);
    const byIndex = new Map(items.map((i) => [i.index, i]));
    const taken = await this.store.blogSlugs(job.blogId);
    const defaultCanonical = input.canonical ?? settings.defaultCanonical;
    const chosen: Array<{ item: ItemRow; slug: string; canonical: CanonicalMode }> = [];
    const seen = new Set<number>();
    for (const selection of input.items) {
      const item = byIndex.get(selection.index);
      if (!item || item.kind !== 'article' || seen.has(selection.index)) {
        throw new DomainError('validation', `no article #${selection.index} in this import`, {
          reason: 'unknown_item',
          index: selection.index,
        });
      }
      seen.add(selection.index);
      if (item.status !== 'ready' || !item.hasBody) {
        throw new DomainError('validation', `article #${selection.index} could not be read`, {
          reason: 'item_not_ready',
          index: selection.index,
        });
      }
      const slug = selection.slug?.trim() ? selection.slug.trim() : normalizeSlug(item.slug);
      if (!slug || !isValidSlug(slug) || isReservedSlug(slug)) {
        throw new DomainError('validation', `article #${selection.index}: choose another slug`, {
          reason: 'invalid_slug',
          index: selection.index,
        });
      }
      // Never overwrite: an existing slug must be skipped or replaced by another one.
      if (taken.has(slug)) {
        throw conflict(`the slug "${slug}" is already used`, 'slug_taken', {
          index: selection.index,
          slug,
        });
      }
      taken.add(slug);
      const canonical =
        (selection.canonical ?? defaultCanonical) === 'zenn' && item.originalUrl ? 'zenn' : 'self';
      chosen.push({ item, slug, canonical });
    }
    const now = this.#now();
    const options: JobOptions = { publishedAs: input.publishedAs ?? 'review' };
    // The background run acts as whoever started it (this session, or this agent client).
    const agentClientId = principal.via === 'agent' ? principal.agentClientId : null;
    // An agent's import takes one slot of the daily import quota per article (design §5.1),
    // atomically and before anything runs; a failure below gives the slots back.
    const quota = await this.#ctx.services.agentQuotas.reserve(
      principal,
      'imports',
      {
        blogId: job.blogId,
        action: 'zenn_import.run',
        targetType: 'zenn_import',
        targetId: job.id,
        metadata: {
          articles: chosen.length,
          quotaAmount: chosen.length,
          publishedAs: options.publishedAs,
          canonical: defaultCanonical,
          source: job.sourceKind,
        },
      },
      { amount: chosen.length, tool: 'import_zenn' },
    );
    await quota.guard(async () => {
      if (
        !(await this.store.setStatus(job.id, 'running', ['preview'], now, {
          total: chosen.length,
          options,
          agentClientId,
        }))
      ) {
        throw conflict('this import changed concurrently', 'concurrent_change');
      }
      for (const { item, slug, canonical } of chosen) {
        await this.store.updateItem(job.id, item.index, {
          status: 'selected',
          targetSlug: slug,
          canonical,
        });
      }
      for (const item of items) {
        if (item.kind === 'article' && item.status === 'ready' && !seen.has(item.index)) {
          await this.store.updateItem(job.id, item.index, { status: 'skipped' });
        }
      }
    });
    await quota.commit();
    await this.#ctx.jobs.enqueue('run', { jobId: job.id });
    return this.view(principal, job.id);
  }

  /** Queue job: import the next few selected articles, then hand over to the next message. */
  async processRun(jobId: string): Promise<void> {
    const job = await this.store.getJob(jobId);
    if (job?.status !== 'running') return;
    const settings = await this.#ctx.settings();
    const principal = this.#principalOf(job);
    const batch = await this.store.nextItems(jobId, 'selected', settings.batchSize);
    let archive: Promise<Map<string, Uint8Array> | null> | null = null;
    const files = (paths: Set<string>) => {
      archive ??= this.#loadArchive(job, settings, paths);
      return archive;
    };
    let done = 0;
    for (const item of batch) {
      if (!(await this.store.claimItem(jobId, item.index))) continue;
      try {
        await this.#importItem(job, principal, item, files, batch);
      } catch (error) {
        await this.store.updateItem(jobId, item.index, {
          status: 'failed',
          error: errorText(error),
        });
      }
      done++;
    }
    const now = this.#now();
    await this.store.bumpCounter(jobId, 'processed', done, now);
    if ((await this.store.countItems(jobId, 'selected')) > 0) {
      await this.#ctx.jobs.enqueue('run', { jobId });
      return;
    }
    await this.store.failUnfinished(jobId);
    if (!(await this.store.setStatus(jobId, 'done', ['running'], now, { blobKey: null }))) return;
    if (job.blobKey) await this.#ctx.services.context.blobs?.delete(job.blobKey).catch(() => {});
    await this.store.dropBodies(jobId);
    const items = await this.store.listItems(jobId);
    await this.#audit(principal, {
      blogId: job.blogId,
      action: 'zenn_import.done',
      targetType: 'zenn_import',
      targetId: jobId,
      metadata: {
        imported: items.filter((i) => i.status === 'imported').length,
        failed: items.filter((i) => i.status === 'failed').length,
      },
    });
  }

  async #loadArchive(
    job: JobRow,
    settings: ZennImportSettings,
    paths: Set<string>,
  ): Promise<Map<string, Uint8Array> | null> {
    const blobs = this.#ctx.services.context.blobs;
    if (!job.blobKey || !blobs) return null;
    const object = await blobs.get(job.blobKey);
    if (!object) return null;
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
    return readArchive(bytes, this.#limits(settings), (path) => paths.has(path));
  }

  async #copyImage(
    job: JobRow,
    principal: Principal,
    ref: ImageRef,
    archive: Map<string, Uint8Array> | null,
  ): Promise<string> {
    const maxBytes = this.#ctx.services.context.config.maxUploadBytes;
    let bytes: Uint8Array;
    let mime: string | null;
    if (ref.kind === 'local') {
      const data = ref.path ? archive?.get(ref.path) : undefined;
      if (!data) throw new Error('the file is not in the repository');
      bytes = data;
      mime = mimeFromPath(ref.path ?? '') ?? sniffImageMime(data);
    } else {
      const fetched = await this.#fetcher.get(ref.url, { maxBytes, accept: 'image/*' });
      bytes = fetched.bytes;
      mime = sniffImageMime(bytes) ?? fetched.contentType?.split(';')[0]?.trim() ?? null;
    }
    if (!mime) throw new Error('unknown image type');
    const filename = (ref.path ?? new URL(ref.url).pathname).split('/').at(-1) ?? null;
    const asset = await this.#ctx.services.assets.uploadDirect(principal, {
      blogId: job.blogId,
      filename: filename?.slice(0, 200) ?? null,
      mime,
      body: bytes.slice().buffer,
    });
    return mediaPath(asset);
  }

  async #importItem(
    job: JobRow,
    principal: Principal,
    item: ItemRow,
    files: (paths: Set<string>) => Promise<Map<string, Uint8Array> | null>,
    batch: ItemRow[],
  ): Promise<void> {
    const { posts } = this.#ctx.services;
    const warnings = [...item.warnings];
    const refs = findImages(item.bodyMd ?? '');
    const replacements = new Map<string, string>();
    for (const ref of refs) {
      if (ref.kind === 'external') {
        warnings.push({
          code: 'image-external',
          message: `Zenn 以外の画像はコピーせず元の URL のままにしました: ${ref.url}`,
        });
        continue;
      }
      try {
        // All local images of the batch come from one read of the archive.
        const archive =
          ref.kind === 'local'
            ? await files(
                new Set(
                  batch.flatMap((b) =>
                    findImages(b.bodyMd ?? '').flatMap((r) => (r.path ? [r.path] : [])),
                  ),
                ),
              )
            : null;
        replacements.set(ref.url, await this.#copyImage(job, principal, ref, archive));
      } catch (error) {
        warnings.push({
          code: 'image-failed',
          message: `画像をコピーできなかったため元の URL のままにしました (${ref.url}): ${errorText(error)}`,
        });
      }
    }
    const bodyMd = rewriteImages(item.bodyMd ?? '', replacements);
    if (item.topics.length > MAX_TOPICS) {
      warnings.push({
        code: 'topics-trimmed',
        message: `トピックは ${MAX_TOPICS} 個までのため、先頭の ${MAX_TOPICS} 個にしました`,
      });
    }
    const parsed = item.published && item.publishedAt ? Date.parse(item.publishedAt) : NaN;
    // A date in the future is not an "original" publish date: never show posts as from later.
    const publishedAt = Number.isNaN(parsed) ? NaN : Math.min(parsed, this.#now());
    const frontmatter: Record<string, unknown> = {
      ...(item.emoji && { emoji: item.emoji }),
      ...(item.articleType && { type: item.articleType }),
      ...(item.topics.length > 0 && { topics: item.topics.slice(0, MAX_TOPICS) }),
      ...(!Number.isNaN(publishedAt) && { published_at: new Date(publishedAt).toISOString() }),
      zenn: {
        slug: item.slug,
        ...(item.originalUrl && item.published && { url: item.originalUrl }),
      },
    };
    const draft = await posts.createDraft(principal, {
      blogId: job.blogId,
      slug: item.targetSlug ?? undefined,
      title: item.title,
      bodyMd,
      frontmatter,
    });
    let status: PostRecord['status'] = draft.post.status;
    if (item.published && job.options.publishedAs === 'review') {
      const requested = await posts.requestReview(principal, draft.post.id, {
        revisionId: draft.revision.id,
        note: 'Zenn から取り込んだ記事です',
      });
      status = requested.status;
    }
    await this.store.insertImportedPost(
      {
        postId: draft.post.id,
        blogId: job.blogId,
        jobId: job.id,
        originalUrl: item.published ? item.originalUrl : null,
        canonical: item.published && item.originalUrl ? (item.canonical ?? 'self') : 'self',
        originalPublishedAt: Number.isNaN(publishedAt) ? null : publishedAt,
        // Articles already public on Zenn are not delivered again unless asked at approval;
        // unpublished drafts are new to everyone, so they follow the usual flow.
        deliver: !item.published,
        listInFeed: false,
      },
      this.#now(),
    );
    await this.store.updateItem(job.id, item.index, {
      status: 'imported',
      postId: draft.post.id,
      postStatus: status,
      warnings,
      error: null,
    });
  }

  // ---- approval ----

  /**
   * Approves imported posts awaiting approval (web session only, through the regular approve
   * path). `deliver`: send them to other servers after the grace period (default: withheld).
   * `listInFeed`: list withheld posts in RSS / Atom anyway.
   */
  async approve(
    principal: Principal,
    jobId: string,
    input: { postIds: string[]; deliver: boolean; listInFeed: boolean },
  ): Promise<{ results: ApproveResult[] }> {
    if (principal.via !== 'session') {
      throw new DomainError('forbidden', 'only a person signed in to the web UI can approve', {
        reason: 'session_required',
      });
    }
    const job = await this.#ownJob(principal, jobId);
    if (input.postIds.length === 0 || input.postIds.length > APPROVE_BATCH) {
      throw new DomainError('validation', `approve 1 to ${APPROVE_BATCH} posts at a time`, {
        reason: 'batch_size',
      });
    }
    // Fail before touching any delivery setting when this person cannot approve at all.
    const blog = await loadBlog(this.#repo, job.blogId);
    await requireBlogCapability(this.#repo, blog, principal, 'approve');
    const items = await this.store.listItems(job.id);
    const itemOf = new Map(items.flatMap((i) => (i.postId ? [[i.postId, i] as const] : [])));
    const results: ApproveResult[] = [];
    for (const postId of input.postIds) {
      const item = itemOf.get(postId);
      if (!item) {
        results.push({ postId, ok: false, reason: 'not_in_import' });
        continue;
      }
      const post = await this.#repo.getPost(postId);
      if (!post || post.deletedAt) {
        results.push({ postId, ok: false, reason: 'deleted' });
        continue;
      }
      if (post.status !== 'awaiting_approval' || !post.headRevisionId) {
        results.push({ postId, ok: false, reason: post.status });
        continue;
      }
      const record = await this.store.getImportedPost(postId);
      if (!record || record.blogId !== job.blogId) {
        results.push({ postId, ok: false, reason: 'not_in_import' });
        continue;
      }
      // Set before approving: in immediate mode the first publish (and the post:afterPublish hook
      // that reads it) runs inside approve. Restored below when the approval fails.
      await this.store.setDelivery(postId, input.deliver, input.listInFeed && !input.deliver);
      try {
        await this.#ctx.services.posts.approve(principal, postId, {
          revisionId: post.headRevisionId,
        });
        await this.store.updateItem(job.id, item.index, {
          status: 'approved',
          postStatus: 'approved',
        });
        results.push({ postId, ok: true });
      } catch (error) {
        await this.store.setDelivery(postId, record.deliver, record.listInFeed);
        results.push({
          postId,
          ok: false,
          reason:
            isDomainError(error) && typeof error.details?.reason === 'string'
              ? error.details.reason
              : errorText(error),
        });
      }
    }
    await this.#audit(principal, {
      blogId: job.blogId,
      action: 'zenn_import.approve',
      targetType: 'zenn_import',
      targetId: job.id,
      metadata: {
        approved: results.filter((r) => r.ok).map((r) => r.postId),
        deliver: input.deliver,
        listInFeed: input.listInFeed && !input.deliver,
      },
    });
    return { results };
  }

  // ---- hooks and ports ----

  /**
   * First publish of an imported post: show the original publish date, and keep the post off
   * other servers unless delivery was chosen at approval.
   */
  async afterPublish(post: PostRecord): Promise<void> {
    const record = await this.store.getImportedPost(post.id);
    if (!record || record.appliedAt !== null) return;
    const repo = this.#repo;
    if (record.originalPublishedAt !== null) {
      const at = Math.min(record.originalPublishedAt, this.#now());
      await repo.updatePost(post.id, { publishedAt: new Date(at) });
    }
    if (!record.deliver) {
      const withheld = await repo.updatePost(
        post.id,
        { federationState: 'withheld' },
        { federationState: ['pending'] },
      );
      if (withheld) {
        await this.#audit(null, {
          blogId: post.blogId,
          action: 'post.withhold_delivery',
          targetType: 'post',
          targetId: post.id,
          revisionId: post.publishedRevisionId,
          metadata: { reason: 'zenn_import', jobId: record.jobId, listInFeed: record.listInFeed },
        });
      }
    }
    await this.store.markApplied(post.id, this.#now());
  }

  async canonicalUrlOf(postId: string): Promise<string | null> {
    const record = await this.store.getImportedPost(postId);
    return record?.canonical === 'zenn' ? record.originalUrl : null;
  }

  externalCanonicalPostIds(): Promise<string[]> {
    return this.store.externalCanonical();
  }

  feedListedPostIds(query: { blogId: string | null; limit: number }): Promise<string[]> {
    return this.store.feedListed(query.blogId, Math.min(query.limit, 100));
  }
}
