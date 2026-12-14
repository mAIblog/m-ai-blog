import { extractLinks, type PreviewWarning } from '../agent/link-check.ts';
import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { ActorRecord, BlogRecord, PostRecord, RevisionRecord } from '../repository.ts';
import type { ServiceContext } from './context.ts';
import { getBlogAccess, loadBlog } from './permissions.ts';

export interface PreviewLink {
  token: string;
  path: string;
  revisionId: Id;
  expiresAt: Date;
}

export interface ResolvedPreview {
  post: PostRecord;
  revision: RevisionRecord;
  blog: BlogRecord;
  actor: ActorRecord;
  html: string;
  expiresAt: Date;
}

const encoder = new TextEncoder();

const base64url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

const fromBase64url = (value: string): Uint8Array<ArrayBuffer> | null => {
  try {
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};

const TOKEN = /^([0-9a-f-]{8,64})\.(\d{1,12})\.([A-Za-z0-9_-]{20,})$/;

/**
 * Signed, expiring preview URLs (/preview/:token) for unpublished revisions. The token is
 * `<revisionId>.<expiresAt seconds>.<HMAC-SHA256>`; nothing is stored server-side.
 */
export class PreviewService {
  readonly #ctx: ServiceContext;
  #key: Promise<CryptoKey> | null = null;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  get enabled(): boolean {
    return Boolean(this.#ctx.config.previewSecret);
  }

  async createLink(
    principal: Principal,
    postId: Id,
    options: { revisionId?: Id; ttlSeconds?: number } = {},
  ): Promise<PreviewLink> {
    const { repo, clock, config } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('post');
    const revisionId = options.revisionId ?? post.headRevisionId;
    const revision = revisionId ? await repo.getRevision(revisionId) : null;
    if (!revision || revision.postId !== post.id) throw notFound('revision');
    const ttl = Math.min(options.ttlSeconds ?? config.previewTtlSeconds, 7 * 24 * 60 * 60);
    const expiresAt = new Date(clock.now().getTime() + ttl * 1000);
    const payload = `${revision.id}.${Math.floor(expiresAt.getTime() / 1000)}`;
    const signature = await crypto.subtle.sign(
      'HMAC',
      await this.#hmacKey(),
      encoder.encode(payload),
    );
    const token = `${payload}.${base64url(signature)}`;
    return { token, path: `/preview/${token}`, revisionId: revision.id, expiresAt };
  }

  /** Public: anyone holding a valid token may read that one revision until it expires. */
  async resolve(token: string): Promise<ResolvedPreview> {
    const { repo, clock, renderer } = this.#ctx;
    const match = TOKEN.exec(token);
    const signature = match?.[3] ? fromBase64url(match[3]) : null;
    if (!match || !signature) throw notFound('preview');
    const payload = `${match[1]}.${match[2]}`;
    const valid = await crypto.subtle.verify(
      'HMAC',
      await this.#hmacKey(),
      signature,
      encoder.encode(payload),
    );
    if (!valid) throw notFound('preview');
    const expiresAt = new Date(Number(match[2]) * 1000);
    if (expiresAt.getTime() <= clock.now().getTime()) {
      throw new DomainError('gone', 'preview link expired');
    }
    const revision = await repo.getRevision(match[1] ?? '');
    if (!revision) throw notFound('preview');
    const post = await repo.getPost(revision.postId);
    if (!post || post.deletedAt) throw notFound('preview');
    const blog = await loadBlog(repo, post.blogId);
    const actor = await repo.getActor(blog.actorId);
    if (!actor) throw notFound('preview');
    const html = revision.html ?? (await renderer.render(revision.bodyMd)).html;
    return { post, revision, blog, actor, html, expiresAt };
  }

  /** Problems an agent should fix before asking for review (renderer warnings + link checks). */
  async warnings(principal: Principal, revisionId: Id): Promise<PreviewWarning[]> {
    const { repo, renderer } = this.#ctx;
    const revision = await repo.getRevision(revisionId);
    if (!revision) throw notFound('revision');
    const blog = await loadBlog(repo, revision.blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('revision');

    const warnings: PreviewWarning[] = [];
    if (!revision.bodyMd.trim()) warnings.push({ code: 'empty-body', message: '本文が空です' });
    const rendered = await renderer.render(revision.bodyMd);
    for (const w of rendered.warnings ?? []) warnings.push({ ...w });

    for (const link of extractLinks(revision.bodyMd)) {
      const { url, line } = link;
      if (!url || /^\s*(javascript|data|vbscript):/i.test(url)) {
        warnings.push({
          code: 'unsafe-link',
          message: `使用できないリンクです: ${url || '(空)'}`,
          line,
        });
      } else if (url.startsWith('/media/')) {
        const asset = await repo.getAssetByKey(decodeURIComponent(url.slice('/media/'.length)));
        if (!asset) {
          warnings.push({ code: 'broken-media', message: `画像が見つかりません: ${url}`, line });
        } else if (asset.blogId !== blog.id) {
          warnings.push({ code: 'foreign-media', message: `別のブログの画像です: ${url}`, line });
        } else if (asset.status !== 'ready') {
          warnings.push({
            code: 'media-not-finalized',
            message: `アップロードが完了していません (finalize_asset を呼んでください): ${url}`,
            line,
          });
        }
      } else if (/^\/@[^/]+\/[^/?#]+/.test(url)) {
        const [, handle = '', slug = ''] = /^\/@([^/]+)\/([^/?#]+)/.exec(url) ?? [];
        const actor = await repo.findActorByHandle(decodeURIComponent(handle));
        const target = actor ? await repo.getBlogByActorId(actor.id) : null;
        const linked = target
          ? await repo.getPostBySlug(target.id, decodeURIComponent(slug))
          : null;
        if (!linked || linked.deletedAt || !linked.publishedRevisionId) {
          warnings.push({
            code: 'broken-internal-link',
            message: `リンク先の公開記事がありません: ${url}`,
            line,
          });
        }
      } else if (url.startsWith('http://')) {
        warnings.push({ code: 'insecure-link', message: `https ではないリンクです: ${url}`, line });
      }
    }
    return warnings;
  }

  #hmacKey(): Promise<CryptoKey> {
    const secret = this.#ctx.config.previewSecret;
    if (!secret) {
      throw new DomainError('invalid_state', 'preview links are not configured (PREVIEW_SECRET)');
    }
    this.#key ??= crypto.subtle.importKey(
      'raw',
      encoder.encode(`preview:${secret}`),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
    return this.#key;
  }
}
