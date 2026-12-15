import type { Id } from '../domain.ts';
import type { InboxItemRecord, RemoteActorRecord } from '../follow/repository.ts';
import type { BlockKind } from './match.ts';

export interface UserBlockRecord {
  id: Id;
  userId: Id;
  kind: BlockKind;
  value: string;
  createdAt: Date;
}

export type DomainBlockSeverity = 'suspend';

export interface DomainBlockRecord {
  id: Id;
  domain: string;
  severity: DomainBlockSeverity;
  /** Private note for the admins. */
  reason: string | null;
  createdByUserId: Id | null;
  createdAt: Date;
}

export const REPORT_REASONS = [
  'spam',
  'abuse',
  'illegal',
  'sensitive',
  'impersonation',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export type ReportTargetType = 'post' | 'remote_actor' | 'remote_object';
export type ReportStatus = 'open' | 'resolved' | 'dismissed';
export type ReportResolutionAction = 'none' | 'unpublish_post' | 'suspend_user' | 'block_domain';

export interface ReportRecord {
  id: Id;
  reporterUserId: Id | null;
  targetType: ReportTargetType;
  /** Post id, actor URI or object URI: reports of the same thing share it. */
  targetKey: string;
  postId: Id | null;
  blogId: Id | null;
  /** The local user a post report is about (the author, or the owner of a user blog). */
  targetUserId: Id | null;
  remoteActorId: Id | null;
  /** Host name of a remote target. */
  targetHost: string | null;
  /** What the reporter saw (title, url, handle...). */
  snapshot: Record<string, unknown> | null;
  reason: ReportReason;
  comment: string | null;
  status: ReportStatus;
  resolutionAction: ReportResolutionAction | null;
  resolutionNote: string | null;
  resolvedByUserId: Id | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

export type NewReport = Omit<
  ReportRecord,
  | 'id'
  | 'status'
  | 'resolutionAction'
  | 'resolutionNote'
  | 'resolvedByUserId'
  | 'resolvedAt'
  | 'createdAt'
> & { reporterUserId: Id; createdAt: Date };

/** Report flood control: at most `max` reports by the reporter since `since`, per window. */
export interface ReportWindow {
  since: Date;
  max: number;
}

export type InsertReportResult =
  | { status: 'created'; report: ReportRecord }
  | { status: 'duplicate'; report: ReportRecord }
  | { status: 'rate_limited' };

export interface ModerationRepository {
  listUserBlocks(userId: Id): Promise<UserBlockRecord[]>;
  countUserBlocks(userId: Id): Promise<number>;
  /** Insert, or the existing row for the same (user, kind, value). */
  insertUserBlock(input: { userId: Id; kind: BlockKind; value: string }): Promise<UserBlockRecord>;
  /** Only the user's own block; null when there is none with that id. */
  deleteUserBlock(id: Id, userId: Id): Promise<UserBlockRecord | null>;

  listDomainBlocks(): Promise<DomainBlockRecord[]>;
  /** Insert, or null when the domain is already blocked. */
  insertDomainBlock(input: {
    domain: string;
    severity: DomainBlockSeverity;
    reason: string | null;
    createdByUserId: Id;
  }): Promise<DomainBlockRecord | null>;
  deleteDomainBlock(id: Id): Promise<DomainBlockRecord | null>;

  /** Remote actors on the domain or one of its subdomains (any port). */
  listRemoteActorsOnDomain(domain: string): Promise<RemoteActorRecord[]>;
  /** Removes follows of the given remote actors (of one user, or of everyone). */
  deleteFollowsOfRemoteActors(remoteActorIds: Id[], userId?: Id): Promise<number>;
  /**
   * Removes timeline items delivered by the given actors or authored by them (of one user, or
   * of everyone).
   */
  deleteInboxItemsOfRemoteActors(
    remoteActors: Array<Pick<RemoteActorRecord, 'id' | 'uri'>>,
    userId?: Id,
  ): Promise<number>;
  getInboxItem(id: Id): Promise<InboxItemRecord | null>;

  /**
   * One INSERT ... SELECT: the report is stored only while the reporter is within every window
   * and has no open report of the same target. A concurrent second click cannot pass either.
   */
  insertReport(input: NewReport, windows: readonly ReportWindow[]): Promise<InsertReportResult>;
  getReport(id: Id): Promise<ReportRecord | null>;
  /** Newest first. */
  listReports(query: {
    status?: ReportStatus;
    limit: number;
    offset: number;
  }): Promise<ReportRecord[]>;
  countReports(status?: ReportStatus): Promise<number>;
  /**
   * Closes the open reports of a target (the one handled and every other report of the same
   * thing). Returns the closed rows.
   */
  closeReports(
    target: { targetType: ReportTargetType; targetKey: string },
    patch: {
      status: Exclude<ReportStatus, 'open'>;
      resolutionAction: ReportResolutionAction;
      resolutionNote: string | null;
      resolvedByUserId: Id;
      resolvedAt: Date;
    },
  ): Promise<ReportRecord[]>;
  /**
   * Account deletion (design §3.1, §7.6): the user's blocks go, and the reports they filed lose
   * their free text (the reporter becomes unknown through the foreign key when the user row goes).
   */
  forgetModerationUser(userId: Id): Promise<void>;
  /**
   * Account deletion: reports about a blog that is deleted lose their snapshot (title, URL and
   * handle of the deleted content) and the open ones are closed. The records stay for the admins.
   */
  closeReportsOfDeletedBlog(blogId: Id, at: Date): Promise<number>;
}
