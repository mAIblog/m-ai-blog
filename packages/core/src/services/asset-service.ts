import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import { agentClientIdOf, type Principal } from '../principal.ts';
import type { BlobObject, BlobStore } from '../ports.ts';
import type { AssetRecord } from '../repository.ts';
import { randomHex, sha256Hex } from '../util.ts';
import { AgentQuotaService } from './agent-quota-service.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import { getBlogAccess, loadBlog, requireBlogCapability } from './permissions.ts';

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

export interface UploadTicket {
  assetId: Id;
  token: string;
  /** Path on this server; PUT the raw bytes with the declared Content-Type. */
  uploadPath: string;
  expiresAt: Date;
  maxBytes: number;
}

export const mediaPath = (asset: Pick<AssetRecord, 'r2Key'>): string => `/media/${asset.r2Key}`;

export class AssetService {
  readonly #ctx: ServiceContext;
  readonly #quotas: AgentQuotaService;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
    this.#quotas = new AgentQuotaService(ctx);
  }

  /** Browser upload (multipart): the bytes are already in the request. */
  async uploadDirect(
    principal: Principal,
    input: { blogId: Id; filename: string | null; mime: string; body: ArrayBuffer },
  ): Promise<AssetRecord> {
    const { repo } = this.#ctx;
    const blobs = this.#blobs();
    const blog = await loadBlog(repo, input.blogId);
    await requireBlogCapability(repo, blog, principal, 'write');
    this.#validate(input.mime, input.body.byteLength);
    // An agent's upload takes its slot of the daily quota (design §5.1).
    const quota = await this.#quotas.reserve(principal, 'uploads', {
      blogId: blog.id,
      action: 'asset.upload',
      targetType: 'asset',
    });
    const asset = await quota.guard(async () => {
      const key = this.#newKey(blog.id, input.mime);
      await blobs.put(key, input.body, { contentType: input.mime });
      return repo.insertAsset({
        blogId: blog.id,
        r2Key: key,
        filename: input.filename,
        mime: input.mime,
        size: input.body.byteLength,
        status: 'ready',
        uploadedByUserId: principal.userId,
      });
    });
    await quota.commit({ targetId: asset.id });
    return asset;
  }

  /** Step 1 of the two-step (MCP) flow: reserve an asset and issue a one-time upload token. */
  async requestUpload(
    principal: Principal,
    input: { blogId: Id; filename: string | null; mime: string; size: number },
  ): Promise<UploadTicket> {
    const { repo, clock, config } = this.#ctx;
    const blog = await loadBlog(repo, input.blogId);
    await requireBlogCapability(repo, blog, principal, 'write');
    this.#validate(input.mime, input.size);
    if (input.size <= 0) throw new DomainError('validation', 'size must be positive');
    const quota = await this.#quotas.reserve(principal, 'uploads', {
      blogId: blog.id,
      action: 'asset.request_upload',
      targetType: 'asset',
    });
    const token = randomHex(32);
    const expiresAt = new Date(clock.now().getTime() + config.uploadTokenTtlSeconds * 1000);
    const asset = await quota.guard(async () => {
      const pending = await repo.insertAsset({
        blogId: blog.id,
        r2Key: this.#newKey(blog.id, input.mime),
        filename: input.filename,
        mime: input.mime,
        size: input.size,
        status: 'pending',
        uploadedByUserId: principal.userId,
      });
      await repo.insertUploadToken({
        tokenHash: await sha256Hex(token),
        assetId: pending.id,
        blogId: blog.id,
        mime: input.mime,
        size: input.size,
        expiresAt,
        createdByUserId: principal.userId,
        agentClientId: agentClientIdOf(principal),
      });
      return pending;
    });
    await quota.commit({ targetId: asset.id });
    return {
      assetId: asset.id,
      token,
      uploadPath: `/api/uploads/${token}`,
      expiresAt,
      maxBytes: input.size,
    };
  }

  /**
   * Step 2: PUT /api/uploads/:token. The token itself is the credential.
   * Header checks run before the token is consumed; once consumed it can never be reused.
   */
  async receiveUpload(
    token: string,
    input: {
      contentType: string | null;
      contentLength: number | null;
      body: () => Promise<ArrayBuffer>;
    },
  ): Promise<{ assetId: Id }> {
    const { repo, clock } = this.#ctx;
    const blobs = this.#blobs();
    const tokenHash = await sha256Hex(token);
    const record = await repo.getUploadToken(tokenHash);
    if (!record) throw notFound('upload token');
    const now = clock.now();
    if (record.usedAt) throw new DomainError('gone', 'upload token already used');
    if (record.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError('gone', 'upload token expired');
    }
    const contentType = input.contentType?.split(';')[0]?.trim().toLowerCase() ?? null;
    if (contentType !== record.mime) {
      throw new DomainError('unsupported_media_type', `expected ${record.mime}`);
    }
    if (input.contentLength !== null && input.contentLength > record.size) {
      throw new DomainError('payload_too_large', `at most ${record.size} bytes`);
    }
    if (!(await repo.consumeUploadToken(tokenHash, now))) {
      throw new DomainError('gone', 'upload token already used or expired');
    }
    const body = await input.body();
    if (body.byteLength !== record.size) {
      throw new DomainError('validation', `expected ${record.size} bytes, got ${body.byteLength}`);
    }
    const asset = await repo.getAsset(record.assetId);
    if (!asset) throw notFound('asset');
    await blobs.put(asset.r2Key, body, { contentType: record.mime });
    return { assetId: asset.id };
  }

  /** Step 3: verify the object landed with the declared size and mark it ready. */
  async finalize(principal: Principal, assetId: Id): Promise<AssetRecord> {
    const { repo } = this.#ctx;
    const blobs = this.#blobs();
    const asset = await repo.getAsset(assetId);
    if (!asset) throw notFound('asset');
    const blog = await loadBlog(repo, asset.blogId);
    await requireBlogCapability(repo, blog, principal, 'write');
    if (asset.status === 'ready') return asset;
    const head = await blobs.head(asset.r2Key);
    if (!head) throw new DomainError('invalid_state', 'upload has not been received');
    if (head.size !== asset.size) {
      throw new DomainError('validation', 'uploaded size does not match the declared size');
    }
    const ready = await repo.updateAsset(asset.id, { status: 'ready' });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'asset.finalize',
      targetType: 'asset',
      targetId: asset.id,
    });
    return ready;
  }

  async listAssets(principal: Principal, blogId: Id): Promise<AssetRecord[]> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('blog');
    return repo.listAssets(blog.id);
  }

  async deleteAsset(principal: Principal, assetId: Id): Promise<void> {
    const { repo } = this.#ctx;
    const asset = await repo.getAsset(assetId);
    if (!asset) throw notFound('asset');
    const blog = await loadBlog(repo, asset.blogId);
    await requireBlogCapability(repo, blog, principal, 'write');
    await this.#blobs().delete(asset.r2Key);
    await repo.deleteAsset(asset.id);
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'asset.delete',
      targetType: 'asset',
      targetId: asset.id,
    });
  }

  /** Public delivery; only finalized assets are served. */
  async getMedia(key: string): Promise<{ asset: AssetRecord; object: BlobObject } | null> {
    const asset = await this.#ctx.repo.getAssetByKey(key);
    if (!asset || asset.status !== 'ready') return null;
    const object = await this.#blobs().get(key);
    return object ? { asset, object } : null;
  }

  #validate(mime: string, size: number): void {
    const { config } = this.#ctx;
    if (!config.allowedUploadMimes.includes(mime)) {
      throw new DomainError('unsupported_media_type', `${mime} is not allowed`, {
        allowed: config.allowedUploadMimes,
      });
    }
    if (size > config.maxUploadBytes) {
      throw new DomainError('payload_too_large', `at most ${config.maxUploadBytes} bytes`);
    }
  }

  #newKey(blogId: Id, mime: string): string {
    return `blogs/${blogId}/${crypto.randomUUID()}.${EXTENSIONS[mime] ?? 'bin'}`;
  }

  #blobs(): BlobStore {
    if (!this.#ctx.blobs) throw new DomainError('invalid_state', 'blob store is not configured');
    return this.#ctx.blobs;
  }
}
