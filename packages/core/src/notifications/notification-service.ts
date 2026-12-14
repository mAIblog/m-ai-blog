import type { Id } from '../domain.ts';
import type { Principal } from '../principal.ts';
import type { ServiceContext } from '../services/context.ts';
import type { NewNotification, NotificationKind, NotificationRecord } from './repository.ts';

export interface NotifyInput {
  /** Recipients; duplicates and the acting user (actorUserId) are skipped. */
  userIds: Id[];
  kind: NotificationKind;
  actorUserId?: Id | null;
  blogId?: Id | null;
  subjectType?: string | null;
  subjectId?: string | null;
  data?: Record<string, unknown> | null;
  /** Also notify the acting user (default false). */
  includeActor?: boolean;
}

export interface NotificationPage {
  items: NotificationRecord[];
  unreadCount: number;
  /** Pass as `before` to get the next page; null when this was the last one. */
  nextBefore: string | null;
}

const MAX_PAGE = 100;

/**
 * Per-user notifications. `notify` is the public API for other services and plugins
 * (it does no permission checks: callers decide who should hear about what).
 */
export class NotificationService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  async notify(input: NotifyInput): Promise<NotificationRecord[]> {
    const actor = input.actorUserId ?? null;
    const recipients = [...new Set(input.userIds)].filter(
      (id) => input.includeActor || id !== actor,
    );
    if (recipients.length === 0) return [];
    const createdAt = this.#ctx.clock.now();
    const rows: NewNotification[] = recipients.map((userId) => ({
      userId,
      createdAt,
      kind: input.kind,
      actorUserId: actor,
      blogId: input.blogId ?? null,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      data: input.data ?? null,
    }));
    return this.#ctx.repo.insertNotifications(rows);
  }

  /** Notifies every instance admin (registration approvals and similar). */
  async notifyInstanceAdmins(input: Omit<NotifyInput, 'userIds'>): Promise<NotificationRecord[]> {
    const admins = await this.#ctx.repo.listUserIdsByRole('admin');
    return this.notify({ ...input, userIds: admins });
  }

  async list(
    principal: Principal,
    options: { unreadOnly?: boolean; limit?: number; before?: Date } = {},
  ): Promise<NotificationPage> {
    const { repo } = this.#ctx;
    const limit = Math.min(Math.max(options.limit ?? 30, 1), MAX_PAGE);
    const [items, unreadCount] = await Promise.all([
      repo.listNotifications({
        userId: principal.userId,
        unreadOnly: options.unreadOnly ?? false,
        limit: limit + 1,
        ...(options.before && { before: options.before }),
      }),
      repo.countUnreadNotifications(principal.userId),
    ]);
    const page = items.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page,
      unreadCount,
      nextBefore: items.length > limit && last ? last.createdAt.toISOString() : null,
    };
  }

  unreadCount(principal: Principal): Promise<number> {
    return this.#ctx.repo.countUnreadNotifications(principal.userId);
  }

  /** Marks the given notifications (or all when ids is omitted) of the principal as read. */
  async markRead(principal: Principal, ids?: Id[]): Promise<{ marked: number }> {
    const marked = await this.#ctx.repo.markNotificationsRead(
      principal.userId,
      ids ?? null,
      this.#ctx.clock.now(),
    );
    return { marked };
  }
}
