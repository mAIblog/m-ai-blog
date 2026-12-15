export type Id = string;
export type IsoDateString = string;

export type InstanceRole = 'admin' | 'member';
export type RegistrationMode = 'invite' | 'approval' | 'open';

export type ActorKind = 'user' | 'org';

export interface Actor {
  id: Id;
  kind: ActorKind;
  handle: string;
  displayName: string;
  summary: string | null;
  userId: Id | null;
}

export type OrgRole = 'owner' | 'admin' | 'editor' | 'author';

export interface OrgMember {
  orgActorId: Id;
  userId: Id;
  role: OrgRole;
}

export interface Blog {
  id: Id;
  actorId: Id;
  title: string;
  description: string | null;
}

export type PostStatus = 'draft' | 'awaiting_approval' | 'scheduled' | 'published';

/**
 * Delivery of a published post to other servers (ActivityPub) and RSS (design §4). The site
 * shows a post as soon as it is published; delivery waits for the grace period because it
 * cannot be taken back. null: never published (or unpublished before delivery).
 */
export type FederationState = 'pending' | 'delivered' | 'withheld';

/** When an agent publish shows up on the site: right away, or after the grace period. */
export type AgentSitePublish = 'immediate' | 'after_grace';

export interface Post {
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
}

export type AuthorKind = 'human' | 'agent';
export type ChangeKind = 'major' | 'minor';

export interface Revision {
  id: Id;
  postId: Id;
  blogId: Id;
  number: number;
  parentId: Id | null;
  authorKind: AuthorKind;
  authorUserId: Id | null;
  agentClientId: string | null;
  title: string;
  bodyMd: string;
  frontmatterJson: string | null;
  contentHash: string;
  html: string | null;
  changeNote: string | null;
  changeKind: ChangeKind | null;
  createdAt: Date;
}

export type SuggestionStatus = 'open' | 'accepted' | 'rejected';

export interface Suggestion {
  id: Id;
  blogId: Id;
  revisionId: Id;
  rangeStart: number;
  rangeEnd: number;
  replacement: string;
  comment: string | null;
  status: SuggestionStatus;
  authorKind: AuthorKind;
}

export interface Approval {
  id: Id;
  blogId: Id;
  revisionId: Id;
  approvedBy: Id | null;
  approvedAt: Date;
  invalidatedAt: Date | null;
}

export interface Asset {
  id: Id;
  blogId: Id;
  r2Key: string;
  mime: string;
  size: number;
}

export type EditGrantOperation = 'suggest' | 'edit' | 'publish';

export interface EditGrant {
  id: Id;
  postId: Id;
  granteeActorUri: string;
  operations: EditGrantOperation[];
  allowedMembers: string[] | null;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface AgentPolicy {
  blogId: Id;
  autoPublishEnabled: boolean;
  dailyLimit: number;
  allowedTopics: string[] | null;
  graceMinutes: number;
  agentSitePublish: AgentSitePublish;
  allowAgentExpedite: boolean;
}
