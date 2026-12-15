import type { RevisionDisplayLevel } from '@m-ai-blog/core';

// JSON shapes returned by packages/server (dates are ISO strings on the wire).

export type PostStatus = 'draft' | 'awaiting_approval' | 'scheduled' | 'published';
export type BlogRole = 'owner' | 'admin' | 'editor' | 'author';
export type ChangeKind = 'major' | 'minor';
/** Delivery to other servers and RSS after the grace period; null before the first publish. */
export type FederationState = 'pending' | 'delivered' | 'withheld';

export interface ActorJson {
  id: string;
  kind: 'user' | 'org';
  handle: string;
  displayName: string;
  summary: string | null;
  userId: string | null;
}

export interface BlogJson {
  id: string;
  actorId: string;
  title: string;
  description: string | null;
  revisionDisplayLevel: RevisionDisplayLevel | null;
}

export interface MyBlogJson {
  blog: BlogJson;
  actor: ActorJson;
  role: BlogRole;
}

export interface PostJson {
  id: string;
  blogId: string;
  authorUserId: string | null;
  slug: string;
  status: PostStatus;
  headRevisionId: string | null;
  publishedRevisionId: string | null;
  scheduledAt: string | null;
  publishedAt: string | null;
  federationState: FederationState | null;
  federationDueAt: string | null;
  revisionDisplayLevel: RevisionDisplayLevel | null;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionJson {
  id: string;
  postId: string;
  number: number;
  parentId: string | null;
  authorKind: 'human' | 'agent';
  authorUserId: string | null;
  /** Member of a remote org who wrote the revision through a delegated edit. */
  authorActorUri?: string | null;
  agentClientId: string | null;
  title: string;
  bodyMd: string;
  frontmatterJson: unknown;
  contentHash: string;
  changeNote: string | null;
  changeKind: ChangeKind | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface PostWithRevisionJson {
  post: PostJson;
  revision: RevisionJson;
}

export interface PostSummaryJson {
  post: PostJson;
  title: string;
  excerpt: string | null;
}

export interface AssetJson {
  id: string;
  url: string;
  mime: string;
  filename: string | null;
  size: number;
}

export type SuggestionStatus = 'open' | 'accepted' | 'rejected';

export interface SuggestionJson {
  id: string;
  blogId: string;
  revisionId: string;
  rangeStart: number;
  rangeEnd: number;
  originalText: string | null;
  replacement: string;
  comment: string | null;
  status: SuggestionStatus;
  authorKind: 'human' | 'agent';
  authorUserId: string | null;
  agentClientId: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  appliedRevisionId: string | null;
  createdAt: string;
}

export interface AgentPolicyJson {
  blogId: string;
  autoPublishEnabled: boolean;
  dailyLimit: number;
  allowedTopics: string[] | null;
  allowedClientIds: string[] | null;
  graceMinutes: number;
  agentSitePublish: 'immediate' | 'after_grace';
  allowAgentExpedite: boolean;
  instanceAllowsAgentExpedite: boolean;
  updatedAt: string | null;
  publishedInLast24h: number;
  canEdit: boolean;
  /** Stricter daily agent quotas of the blog (null: the instance value). */
  dailyDraftLimit: number | null;
  dailyReviewLimit: number | null;
  dailyUploadLimit: number | null;
  dailyImportLimit: number | null;
  instanceDailyLimits: AgentDailyLimitsJson;
  effectiveDailyLimits: AgentDailyLimitsJson;
  usageLast24h: AgentDailyLimitsJson;
}

export type AgentQuotaKind = 'drafts' | 'reviews' | 'publishes' | 'uploads' | 'imports';

export type AgentDailyLimitsJson = Record<AgentQuotaKind, number>;

/** GET /api/agents/usage: the signed-in user's daily agent quotas. */
export interface AgentUsageJson {
  windowHours: number;
  limits: AgentDailyLimitsJson;
  used: AgentDailyLimitsJson;
  byClient: Record<string, AgentDailyLimitsJson>;
  nextReleaseAt: Record<AgentQuotaKind, string | null>;
}

export type AgentScope =
  | 'posts:read'
  | 'drafts:write'
  | 'assets:write'
  | 'review:request'
  | 'posts:publish'
  | 'posts:expedite';

export interface AgentConnectionJson {
  grantId: string;
  clientId: string;
  clientName: string;
  redirectHost: string | null;
  scopes: string[];
  blogIds: string[];
  createdAt: string;
  expiresAt: string | null;
}

export interface ConsentJson {
  client: {
    id: string;
    name: string;
    domain: string | null;
    uri: string | null;
    redirectHost: string;
    redirectIsLoopback: boolean;
  };
  requestedScopes: AgentScope[];
  scopes: AgentScope[];
  defaultScopes: AgentScope[];
  blogs: Array<{ id: string; title: string; handle: string; role: BlogRole }>;
}

export interface PreviewLinkJson {
  token: string;
  path: string;
  url: string;
  revisionId: string;
  expiresAt: string;
}

export interface ResolvedDisplayJson {
  level: RevisionDisplayLevel;
  clampedByCap: boolean;
  source: 'instance' | 'blog' | 'post';
}

export interface InstanceDisplayJson {
  default: RevisionDisplayLevel;
  cap: RevisionDisplayLevel;
  showEditor: boolean;
  showAiInvolvement: boolean;
  allowedLevels: RevisionDisplayLevel[];
}

export interface BlogDisplayJson {
  level: RevisionDisplayLevel | null;
  showEditor: boolean | null;
  showAiInvolvement: boolean | null;
  effective: ResolvedDisplayJson;
  cap: RevisionDisplayLevel;
  allowedLevels: RevisionDisplayLevel[];
}

export interface PostDisplayJson {
  level: RevisionDisplayLevel | null;
  effective: ResolvedDisplayJson;
  cap: RevisionDisplayLevel;
  allowedLevels: RevisionDisplayLevel[];
}
