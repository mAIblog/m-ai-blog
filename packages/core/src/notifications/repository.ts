import type { Id } from '../domain.ts';

/** Kinds the core emits. Plugins may add their own (e.g. 'follow'), so the column is open text. */
export type CoreNotificationKind =
  | 'org_invitation'
  | 'org_invitation_accepted'
  | 'user_pending_approval'
  | 'registration_approved'
  | 'review_requested'
  | 'post_published'
  | 'post_delivered_by_agent'
  /** Instance admins: someone reported content (design §7.6). */
  | 'report_created'
  /** Blog approvers: an instance admin unpublished a post after a report. */
  | 'post_unpublished_by_admin';

// oxlint-disable-next-line typescript/ban-types
export type NotificationKind = CoreNotificationKind | (string & {});

export interface NotificationRecord {
  id: Id;
  userId: Id;
  kind: NotificationKind;
  actorUserId: Id | null;
  blogId: Id | null;
  subjectType: string | null;
  subjectId: string | null;
  data: Record<string, unknown> | null;
  readAt: Date | null;
  createdAt: Date;
}

export type NewNotification = Omit<NotificationRecord, 'id' | 'readAt' | 'createdAt'> & {
  /** The service clock's time; paging by `before` relies on it. */
  createdAt?: Date;
};

export interface NotificationListQuery {
  userId: Id;
  unreadOnly: boolean;
  limit: number;
  /** Only notifications created strictly before this instant (paging). */
  before?: Date;
}

export interface NotificationRepository {
  insertNotifications(input: NewNotification[]): Promise<NotificationRecord[]>;
  /** Newest first. */
  listNotifications(query: NotificationListQuery): Promise<NotificationRecord[]>;
  countUnreadNotifications(userId: Id): Promise<number>;
  /** ids null: every unread notification of the user. Returns the number marked. */
  markNotificationsRead(userId: Id, ids: Id[] | null, at: Date): Promise<number>;
  /** User ids with the given instance role (admins receive instance-level notices). */
  listUserIdsByRole(role: 'admin' | 'member'): Promise<Id[]>;
}
