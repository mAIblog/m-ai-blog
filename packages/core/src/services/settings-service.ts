import { MAX_GRACE_MINUTES } from '../agent/policy.ts';
import {
  AGENT_QUOTA_KINDS,
  isValidDailyLimit,
  MAX_AGENT_DAILY_LIMIT,
  type AgentDailyLimits,
  type AgentQuotaKind,
} from '../agent/quota.ts';
import { instanceDailyLimits } from './agent-quota-service.ts';
import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { InstanceSettingsRecord } from '../repository.ts';
import {
  allowedLevels,
  compareRevisionDisplayLevels,
  resolveRevisionDisplay,
  type ResolvedRevisionDisplay,
  type RevisionDisplayLevel,
} from '../settings/revision-display.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import {
  getBlogAccess,
  loadBlog,
  requireBlogCapability,
  requireInstanceAdmin,
} from './permissions.ts';

export interface InstanceRevisionDisplaySettings {
  default: RevisionDisplayLevel;
  cap: RevisionDisplayLevel;
  showEditor: boolean;
  showAiInvolvement: boolean;
  allowedLevels: RevisionDisplayLevel[];
}

export interface BlogRevisionDisplaySettings {
  level: RevisionDisplayLevel | null;
  showEditor: boolean | null;
  showAiInvolvement: boolean | null;
  effective: ResolvedRevisionDisplay;
  cap: RevisionDisplayLevel;
  allowedLevels: RevisionDisplayLevel[];
}

export interface PostRevisionDisplaySettings {
  level: RevisionDisplayLevel | null;
  effective: ResolvedRevisionDisplay;
  cap: RevisionDisplayLevel;
  allowedLevels: RevisionDisplayLevel[];
}

export interface InstanceGeneralSettings extends Pick<
  InstanceSettingsRecord,
  'name' | 'publishGraceMinutes' | 'allowAgentExpedite'
> {
  /** Daily agent quotas per user (blog owners can only go lower). */
  agentDailyLimits: AgentDailyLimits;
}

export type InstanceGeneralPatch = Partial<
  Pick<InstanceSettingsRecord, 'name' | 'publishGraceMinutes' | 'allowAgentExpedite'>
> & { agentDailyLimits?: Partial<AgentDailyLimits> };

const INSTANCE_LIMIT_FIELDS = {
  drafts: 'agentDailyDrafts',
  reviews: 'agentDailyReviews',
  publishes: 'agentDailyPublishes',
  uploads: 'agentDailyUploads',
  imports: 'agentDailyImports',
} as const satisfies Record<AgentQuotaKind, keyof InstanceSettingsRecord>;

const toGeneralView = (s: InstanceSettingsRecord): InstanceGeneralSettings => ({
  name: s.name,
  publishGraceMinutes: s.publishGraceMinutes,
  allowAgentExpedite: s.allowAgentExpedite,
  agentDailyLimits: instanceDailyLimits(s),
});

const toInstanceView = (s: InstanceSettingsRecord): InstanceRevisionDisplaySettings => ({
  default: s.revisionDisplayDefault,
  cap: s.revisionDisplayCap,
  showEditor: s.revisionShowEditor,
  showAiInvolvement: s.revisionShowAiInvolvement,
  allowedLevels: allowedLevels(s.revisionDisplayCap),
});

function assertWithinCap(level: RevisionDisplayLevel | null, cap: RevisionDisplayLevel): void {
  if (level !== null && compareRevisionDisplayLevels(level, cap) > 0) {
    throw new DomainError('validation', `level ${level} exceeds the instance cap ${cap}`, {
      reason: 'exceeds_cap',
      cap,
      allowedLevels: allowedLevels(cap),
    });
  }
}

export class SettingsService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async getInstanceRevisionDisplay(): Promise<InstanceRevisionDisplaySettings> {
    return toInstanceView(await this.#ctx.repo.getInstanceSettings());
  }

  /** Lowering the cap is allowed even if blog/post values exceed it; display clamps them. */
  async updateInstanceRevisionDisplay(
    principal: Principal,
    patch: Partial<Omit<InstanceRevisionDisplaySettings, 'allowedLevels'>>,
  ): Promise<InstanceRevisionDisplaySettings> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const current = await repo.getInstanceSettings();
    const next = {
      revisionDisplayDefault: patch.default ?? current.revisionDisplayDefault,
      revisionDisplayCap: patch.cap ?? current.revisionDisplayCap,
      revisionShowEditor: patch.showEditor ?? current.revisionShowEditor,
      revisionShowAiInvolvement: patch.showAiInvolvement ?? current.revisionShowAiInvolvement,
    };
    assertWithinCap(next.revisionDisplayDefault, next.revisionDisplayCap);
    const updated = await repo.updateInstanceSettings(next);
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'settings.instance_revision_display',
      metadata: { ...next },
    });
    return toInstanceView(updated);
  }

  async getInstanceGeneral(): Promise<InstanceGeneralSettings> {
    return toGeneralView(await this.#ctx.repo.getInstanceSettings());
  }

  async updateInstanceGeneral(
    principal: Principal,
    patch: InstanceGeneralPatch,
  ): Promise<InstanceGeneralSettings> {
    const { repo } = this.#ctx;
    await requireInstanceAdmin(repo, principal);
    const grace = patch.publishGraceMinutes;
    if (
      grace !== undefined &&
      (!Number.isInteger(grace) || grace < 0 || grace > MAX_GRACE_MINUTES)
    ) {
      throw new DomainError(
        'validation',
        `publishGraceMinutes must be an integer in 0..${MAX_GRACE_MINUTES}`,
        { field: 'publishGraceMinutes' },
      );
    }
    const { agentDailyLimits, ...rest } = patch;
    const limits: Partial<InstanceSettingsRecord> = {};
    for (const kind of AGENT_QUOTA_KINDS) {
      const value = agentDailyLimits?.[kind];
      if (value === undefined) continue;
      if (!isValidDailyLimit(value)) {
        throw new DomainError(
          'validation',
          `agentDailyLimits.${kind} must be an integer in 0..${MAX_AGENT_DAILY_LIMIT}`,
          { field: `agentDailyLimits.${kind}` },
        );
      }
      limits[INSTANCE_LIMIT_FIELDS[kind]] = value;
    }
    const s = await repo.updateInstanceSettings({ ...rest, ...limits });
    await audit(this.#ctx, principal, {
      blogId: null,
      action: 'settings.instance_general',
      metadata: { ...patch },
    });
    return toGeneralView(s);
  }

  async getBlogRevisionDisplay(
    principal: Principal,
    blogId: Id,
  ): Promise<BlogRevisionDisplaySettings> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('blog');
    const s = await repo.getInstanceSettings();
    return {
      level: blog.revisionDisplayLevel,
      showEditor: blog.revisionShowEditor,
      showAiInvolvement: blog.revisionShowAiInvolvement,
      effective: resolveRevisionDisplay(
        { default: s.revisionDisplayDefault, cap: s.revisionDisplayCap },
        blog.revisionDisplayLevel,
        null,
      ),
      cap: s.revisionDisplayCap,
      allowedLevels: allowedLevels(s.revisionDisplayCap),
    };
  }

  /** null means "inherit from the instance". Values above the cap are rejected. */
  async updateBlogRevisionDisplay(
    principal: Principal,
    blogId: Id,
    patch: {
      level?: RevisionDisplayLevel | null;
      showEditor?: boolean | null;
      showAiInvolvement?: boolean | null;
    },
  ): Promise<BlogRevisionDisplaySettings> {
    const { repo } = this.#ctx;
    const blog = await loadBlog(repo, blogId);
    await requireBlogCapability(repo, blog, principal, 'manage');
    const s = await repo.getInstanceSettings();
    if (patch.level !== undefined) assertWithinCap(patch.level, s.revisionDisplayCap);
    await repo.updateBlog(blog.id, {
      ...(patch.level !== undefined && { revisionDisplayLevel: patch.level }),
      ...(patch.showEditor !== undefined && { revisionShowEditor: patch.showEditor }),
      ...(patch.showAiInvolvement !== undefined && {
        revisionShowAiInvolvement: patch.showAiInvolvement,
      }),
    });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'settings.blog_revision_display',
      targetType: 'blog',
      targetId: blog.id,
      metadata: { ...patch },
    });
    return this.getBlogRevisionDisplay(principal, blogId);
  }

  async getPostRevisionDisplay(
    principal: Principal,
    postId: Id,
  ): Promise<PostRevisionDisplaySettings> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('post');
    const s = await repo.getInstanceSettings();
    return {
      level: post.revisionDisplayLevel,
      effective: resolveRevisionDisplay(
        { default: s.revisionDisplayDefault, cap: s.revisionDisplayCap },
        blog.revisionDisplayLevel,
        post.revisionDisplayLevel,
      ),
      cap: s.revisionDisplayCap,
      allowedLevels: allowedLevels(s.revisionDisplayCap),
    };
  }

  async updatePostRevisionDisplay(
    principal: Principal,
    postId: Id,
    level: RevisionDisplayLevel | null,
  ): Promise<PostRevisionDisplaySettings> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    await requireBlogCapability(repo, blog, principal, 'approve');
    const s = await repo.getInstanceSettings();
    assertWithinCap(level, s.revisionDisplayCap);
    await repo.updatePost(post.id, { revisionDisplayLevel: level });
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'settings.post_revision_display',
      targetType: 'post',
      targetId: post.id,
      metadata: { level },
    });
    return this.getPostRevisionDisplay(principal, postId);
  }
}
