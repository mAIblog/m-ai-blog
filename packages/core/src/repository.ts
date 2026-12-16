import type {
  ActorKind,
  AgentSitePublish,
  AuthorKind,
  ChangeKind,
  FederationState,
  Id,
  InstanceRole,
  OrgRole,
  PostStatus,
  RegistrationMode,
  SuggestionStatus,
} from './domain.ts';
import type { RevisionDisplayLevel } from './settings/revision-display.ts';
import type { MembershipRepository, UserStatus } from './admin/repository.ts';
import type { NotificationRepository } from './notifications/repository.ts';
import type { SiteRepository } from './site/repository.ts';
import type { FollowRepository } from './follow/repository.ts';
import type { EditGrantRepository } from './delegation/repository.ts';
import type { ModerationRepository } from './moderation/repository.ts';
import type { AccountRepository } from './account/repository.ts';
import type { ContactRepository } from './contact/repository.ts';
import type { ReactionRepository } from './reactions/repository.ts';
import type { SearchRepository } from './search/repository.ts';

// Persistence port for the service layer. packages/db implements it with Drizzle.

export interface InstanceSettingsRecord {
  name: string;
  registrationMode: RegistrationMode;
  revisionDisplayDefault: RevisionDisplayLevel;
  revisionDisplayCap: RevisionDisplayLevel;
  revisionShowEditor: boolean;
  revisionShowAiInvolvement: boolean;
  /** Minutes between a site publish and delivery to other servers / RSS (design §4). */
  publishGraceMinutes: number;
  /** Whether blogs may let agents expedite delivery (deliver_now); off by default. */
  allowAgentExpedite: boolean;
  /** Daily agent quotas per user (all agents together), rolling 24 hours; 0 disables. */
  agentDailyDrafts: number;
  agentDailyReviews: number;
  agentDailyPublishes: number;
  agentDailyUploads: number;
  agentDailyImports: number;
}

export interface UserRecord {
  id: Id;
  name: string;
  role: InstanceRole;
  status: UserStatus;
}

export interface OrgMemberRecord {
  orgActorId: Id;
  userId: Id;
  role: OrgRole;
  name: string;
  email: string;
  createdAt: Date;
}

export interface ActorRecord {
  id: Id;
  kind: ActorKind;
  handle: string;
  displayName: string;
  summary: string | null;
  userId: Id | null;
}

export interface BlogRecord {
  id: Id;
  actorId: Id;
  title: string;
  description: string | null;
  revisionDisplayLevel: RevisionDisplayLevel | null;
  revisionShowEditor: boolean | null;
  revisionShowAiInvolvement: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PostRecord {
  id: Id;
  blogId: Id;
  ownerActorId: Id;
  authorUserId: Id | null;
  slug: string;
  status: PostStatus;
  headRevisionId: Id | null;
  publishedRevisionId: Id | null;
  scheduledAt: Date | null;
  publishedAt: Date | null;
  /** Delivery to other servers and RSS; null until the post is first published. */
  federationState: FederationState | null;
  /** When the pending delivery goes out (set while scheduled too, for the planned delivery). */
  federationDueAt: Date | null;
  revisionDisplayLevel: RevisionDisplayLevel | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface RevisionRecord {
  id: Id;
  blogId: Id;
  postId: Id;
  number: number;
  parentId: Id | null;
  authorKind: AuthorKind;
  authorUserId: Id | null;
  /** Remote member who wrote the revision through a delegated edit (design §7.2). */
  authorActorUri: string | null;
  agentClientId: string | null;
  title: string;
  bodyMd: string;
  frontmatterJson: unknown;
  contentHash: string;
  html: string | null;
  excerpt: string | null;
  changeNote: string | null;
  changeKind: ChangeKind | null;
  publishedAt: Date | null;
  createdAt: Date;
}

export interface ApprovalRecord {
  id: Id;
  blogId: Id;
  revisionId: Id;
  /** null once the approving account was deleted. */
  approvedBy: Id | null;
  /** Set when an agent published under the blog's auto-publish policy. */
  agentClientId: string | null;
  approvedAt: Date;
  invalidatedAt: Date | null;
}

export interface SuggestionRecord {
  id: Id;
  blogId: Id;
  revisionId: Id;
  rangeStart: number;
  rangeEnd: number;
  originalText: string | null;
  replacement: string;
  comment: string | null;
  status: SuggestionStatus;
  authorKind: AuthorKind;
  authorUserId: Id | null;
  agentClientId: string | null;
  resolvedByUserId: Id | null;
  resolvedAt: Date | null;
  appliedRevisionId: Id | null;
  createdAt: Date;
}

export type NewSuggestion = Omit<
  SuggestionRecord,
  'id' | 'createdAt' | 'status' | 'resolvedByUserId' | 'resolvedAt' | 'appliedRevisionId'
>;

export interface AgentPolicyRecord {
  blogId: Id;
  autoPublishEnabled: boolean;
  dailyLimit: number;
  /** null or empty: any topic. */
  allowedTopics: string[] | null;
  /** null: any connected agent. */
  allowedClientIds: string[] | null;
  graceMinutes: number;
  /** after_grace: the site publish waits for the grace period; immediate: only delivery waits. */
  agentSitePublish: AgentSitePublish;
  /** Agents may expedite delivery with deliver_now (also needs the instance switch). */
  allowAgentExpedite: boolean;
  /**
   * Stricter daily quotas for agents in this blog (null: the instance value, which also caps
   * these). Agent publishes use dailyLimit.
   */
  dailyDraftLimit: number | null;
  dailyReviewLimit: number | null;
  dailyUploadLimit: number | null;
  dailyImportLimit: number | null;
  updatedAt: Date | null;
}

export type AssetStatus = 'pending' | 'ready';

export interface AssetRecord {
  id: Id;
  blogId: Id;
  r2Key: string;
  filename: string | null;
  mime: string;
  size: number;
  status: AssetStatus;
  uploadedByUserId: Id | null;
  createdAt: Date;
}

export interface UploadTokenRecord {
  tokenHash: string;
  assetId: Id;
  blogId: Id;
  mime: string;
  size: number;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface AuditEntry {
  blogId: Id | null;
  actorUserId: Id | null;
  /** Remote actor that signed a delegated request. */
  actorUri?: string | null;
  agentClientId?: string | null;
  /** Edit grant the action was authorized by. */
  grantId?: Id | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  revisionId?: Id | null;
  revisionHash?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface AgentUsageRow {
  action: string;
  agentClientId: string;
  amount: number;
  /** Oldest counted row in the window (when the next slot frees up). */
  oldest: Date;
}

export interface PublishedEntry {
  post: PostRecord;
  revision: RevisionRecord;
  actor: ActorRecord;
}

/** A published post as the sitemap needs it (no body). */
export interface PublicPostRef {
  id: Id;
  blogId: Id;
  /** Handle of the blog's actor (the post URL is /@handle/slug). */
  handle: string;
  slug: string;
  federationState: FederationState | null;
  /** When the public version was published (revision), else the post's publish time. */
  lastModified: Date;
}

/** A blog with delivered posts, as the sitemap needs it. */
export interface PublicBlogRef {
  blogId: Id;
  handle: string;
  /** Latest lastModified of its delivered posts. */
  lastModified: Date;
}

/** published: has a public version; drafts: head is not the published version. */
export type PostVisibility = 'published' | 'drafts' | 'all';

export interface PostListQuery {
  blogId: Id;
  visibility: PostVisibility;
  limit: number;
  offset: number;
}

export type PostPatch = Partial<
  Pick<
    PostRecord,
    | 'slug'
    | 'status'
    | 'headRevisionId'
    | 'publishedRevisionId'
    | 'scheduledAt'
    | 'publishedAt'
    | 'federationState'
    | 'federationDueAt'
    | 'revisionDisplayLevel'
    | 'deletedAt'
  >
>;

/** Optimistic guard: the update applies only when every given field still matches. */
export interface PostGuard {
  headRevisionId?: Id | null;
  status?: PostStatus[];
  federationState?: Array<FederationState | null>;
}

export type NewRevision = Omit<
  RevisionRecord,
  'id' | 'createdAt' | 'html' | 'excerpt' | 'publishedAt'
>;

export type RevisionPatch = Partial<
  Pick<RevisionRecord, 'html' | 'excerpt' | 'changeNote' | 'changeKind' | 'publishedAt'> & {
    /** Plain text of the sanitized HTML for site search (htmlToSearchText). */
    searchText: string | null;
  }
>;

export interface Repository
  extends
    SiteRepository,
    NotificationRepository,
    MembershipRepository,
    FollowRepository,
    EditGrantRepository,
    ModerationRepository,
    AccountRepository,
    ContactRepository,
    ReactionRepository,
    SearchRepository {
  getInstanceSettings(): Promise<InstanceSettingsRecord>;
  updateInstanceSettings(patch: Partial<InstanceSettingsRecord>): Promise<InstanceSettingsRecord>;

  getUser(id: Id): Promise<UserRecord | null>;
  /** Case-insensitive lookup. */
  findUserByEmail(email: string): Promise<UserRecord | null>;

  getActor(id: Id): Promise<ActorRecord | null>;
  getActors(ids: Id[]): Promise<ActorRecord[]>;
  findActorByHandle(handle: string): Promise<ActorRecord | null>;
  findActorByUserId(userId: Id): Promise<ActorRecord | null>;
  /** Throws DomainError('conflict') when the handle is taken. */
  createActor(input: {
    kind: ActorKind;
    handle: string;
    displayName: string;
    summary?: string | null;
    userId: Id | null;
  }): Promise<ActorRecord>;
  createOrg(input: { actorId: Id; createdByUserId: Id }): Promise<void>;
  addOrgMember(input: { orgActorId: Id; userId: Id; role: OrgRole }): Promise<void>;
  getOrgRole(orgActorId: Id, userId: Id): Promise<OrgRole | null>;
  listOrgMemberships(userId: Id): Promise<Array<{ orgActorId: Id; role: OrgRole }>>;
  /** Members of an org with their user names, oldest membership first. */
  listOrgMembers(orgActorId: Id): Promise<OrgMemberRecord[]>;

  getBlog(id: Id): Promise<BlogRecord | null>;
  getBlogByActorId(actorId: Id): Promise<BlogRecord | null>;
  listBlogsByActorIds(actorIds: Id[]): Promise<BlogRecord[]>;
  createBlog(input: {
    actorId: Id;
    title: string;
    description?: string | null;
  }): Promise<BlogRecord>;
  updateBlog(
    id: Id,
    patch: Partial<
      Pick<
        BlogRecord,
        | 'title'
        | 'description'
        | 'revisionDisplayLevel'
        | 'revisionShowEditor'
        | 'revisionShowAiInvolvement'
      >
    >,
  ): Promise<BlogRecord>;

  getPost(id: Id): Promise<PostRecord | null>;
  getPostBySlug(blogId: Id, slug: string): Promise<PostRecord | null>;
  /** Throws DomainError('conflict') when the slug is taken in the blog. */
  createPost(input: {
    blogId: Id;
    ownerActorId: Id;
    authorUserId: Id | null;
    slug: string;
  }): Promise<PostRecord>;
  /** Returns null when the guard did not match (concurrent change). */
  updatePost(id: Id, patch: PostPatch, guard?: PostGuard): Promise<PostRecord | null>;
  /** Excludes soft-deleted posts. Newest first. */
  listPosts(query: PostListQuery): Promise<PostRecord[]>;
  /**
   * Published, non-deleted posts with their published revision, newest first by the post's first
   * publication (`posts.published_at`), not by its latest revision: editing or importing an old
   * post must not move it to the top.
   */
  /** `federatedOnly`: only posts already delivered to other servers (feeds, ActivityPub). */
  listPublishedEntries(query: {
    blogId?: Id;
    limit: number;
    federatedOnly?: boolean;
    /** Only these posts (at most 100 ids: D1 binds at most 100 parameters). */
    postIds?: Id[];
  }): Promise<PublishedEntry[]>;

  /**
   * Published, non-deleted posts without their bodies (sitemap), ordered by id so pages are
   * stable. `deliveredOnly`: only posts already delivered (feeds and the sitemap list no others).
   */
  listPublicPostRefs(query: {
    limit: number;
    offset?: number;
    deliveredOnly?: boolean;
    /** Only these posts (at most 100 ids: D1 binds at most 100 parameters). */
    postIds?: Id[];
  }): Promise<PublicPostRef[]>;
  /** Number of published, non-deleted, delivered posts. */
  countDeliveredPosts(): Promise<number>;
  /** Blogs with at least one delivered post, ordered by handle. */
  listDeliveredBlogs(): Promise<PublicBlogRef[]>;

  getRevision(id: Id): Promise<RevisionRecord | null>;
  getRevisions(ids: Id[]): Promise<RevisionRecord[]>;
  /** Ascending by number. */
  listRevisions(postId: Id): Promise<RevisionRecord[]>;
  /** Throws DomainError('conflict') when (post_id, number) already exists. */
  insertRevision(input: NewRevision): Promise<RevisionRecord>;
  deleteRevision(id: Id): Promise<void>;
  updateRevision(id: Id, patch: RevisionPatch): Promise<RevisionRecord>;

  insertApproval(input: {
    blogId: Id;
    revisionId: Id;
    approvedBy: Id;
    agentClientId?: string | null;
  }): Promise<ApprovalRecord>;
  findActiveApproval(revisionId: Id): Promise<ApprovalRecord | null>;
  invalidateApprovals(postId: Id, at: Date): Promise<number>;

  insertAsset(input: Omit<AssetRecord, 'id' | 'createdAt'>): Promise<AssetRecord>;
  getAsset(id: Id): Promise<AssetRecord | null>;
  getAssetByKey(key: string): Promise<AssetRecord | null>;
  updateAsset(id: Id, patch: Partial<Pick<AssetRecord, 'status' | 'size'>>): Promise<AssetRecord>;
  listAssets(blogId: Id): Promise<AssetRecord[]>;
  deleteAsset(id: Id): Promise<void>;

  insertUploadToken(
    input: Omit<UploadTokenRecord, 'usedAt'> & {
      createdByUserId: Id | null;
      agentClientId: string | null;
    },
  ): Promise<void>;
  getUploadToken(tokenHash: string): Promise<UploadTokenRecord | null>;
  /** Atomically marks the token used; false when it was already used or expired. */
  consumeUploadToken(tokenHash: string, at: Date): Promise<boolean>;

  insertAudit(entry: AuditEntry): Promise<void>;
  /**
   * Daily agent quota reservation (design §5.1): inserts the audit row of an agent operation
   * only while the counted rows since `since` leave room for `amount` more, for the user and
   * (when given) for the blog. Counted rows are agent rows (not of a background batch) with one
   * of `actions`, each weighing metadata.quotaAmount (1 when absent). One INSERT ... SELECT, so
   * concurrent callers cannot overshoot. Returns the new row id, or null when a limit is reached.
   */
  reserveAgentQuota(input: {
    entry: AuditEntry & { blogId: Id; actorUserId: Id; agentClientId: string };
    actions: readonly string[];
    since: Date;
    amount: number;
    userMax: number;
    blogMax: number | null;
  }): Promise<Id | null>;
  /** Fills in what a reserved audit row could not know yet (e.g. the id of what was created). */
  completeAuditReservation(
    id: Id,
    patch: Pick<
      AuditEntry,
      | 'actorUri'
      | 'grantId'
      | 'targetType'
      | 'targetId'
      | 'revisionId'
      | 'revisionHash'
      | 'metadata'
    >,
  ): Promise<void>;
  /** Renames a reserved audit row's action so it no longer counts against the quota. */
  releaseAuditQuota(id: Id, action: string): Promise<void>;
  /** `action` may list several; `agentOnly` counts rows written by an agent only. */
  countAudit(query: {
    blogId: Id;
    action: string | string[];
    since: Date;
    agentOnly?: boolean;
  }): Promise<number>;

  /**
   * Agent operations since `since` for the daily quotas: audit rows with one of `actions`,
   * written by an agent and not by a background batch, of one user or one blog. Grouped by
   * action and agent client; amount sums metadata.quotaAmount (1 when absent).
   */
  agentUsage(query: {
    userId?: Id;
    blogId?: Id;
    actions: readonly string[];
    since: Date;
  }): Promise<AgentUsageRow[]>;

  insertSuggestions(input: NewSuggestion[]): Promise<SuggestionRecord[]>;
  getSuggestion(id: Id): Promise<SuggestionRecord | null>;
  /** Suggestions on any revision of the post, oldest first. */
  listSuggestions(postId: Id, status?: SuggestionStatus): Promise<SuggestionRecord[]>;
  /** Resolves an open suggestion; null when it was no longer open. */
  resolveSuggestion(
    id: Id,
    patch: {
      status: Exclude<SuggestionStatus, 'open'>;
      resolvedByUserId: Id;
      resolvedAt: Date;
      appliedRevisionId?: Id | null;
    },
  ): Promise<SuggestionRecord | null>;

  getAgentPolicy(blogId: Id): Promise<AgentPolicyRecord | null>;
  upsertAgentPolicy(
    blogId: Id,
    patch: Partial<Omit<AgentPolicyRecord, 'blogId' | 'updatedAt'>> & { updatedByUserId: Id },
  ): Promise<AgentPolicyRecord>;
}
