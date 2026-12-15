'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import { ErrorText } from './ui.tsx';

interface NotificationJson {
  id: string;
  kind: string;
  blogId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  data: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

interface InvitationJson {
  invitation: { id: string; role: string; expiresAt: string };
  org: { handle: string; displayName: string; blogId: string | null };
}

const ORG_ROLE: Record<string, string> = {
  owner: 'オーナー',
  admin: '管理者',
  editor: '編集者',
  author: '執筆者',
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function describe(n: NotificationJson): { text: string; href: string | null } {
  const d = n.data ?? {};
  switch (n.kind) {
    case 'org_invitation':
      return {
        text: `Org「${str(d.orgName) || str(d.orgHandle)}」に${ORG_ROLE[str(d.role)] ?? ''}として招待されました`,
        href: null,
      };
    case 'org_invitation_accepted':
      return {
        text: `@${str(d.orgHandle)} への招待が承諾されました`,
        href: n.blogId ? `/dashboard/blogs/${n.blogId}` : null,
      };
    case 'user_pending_approval':
      return {
        text: `${str(d.name)} (${str(d.email)}) が登録の承認を待っています`,
        href: '/admin/users',
      };
    case 'registration_approved':
      return { text: '登録が承認されました', href: null };
    case 'review_requested':
      return {
        text: `「${str(d.title)}」のレビューが依頼されました${d.agentClientId ? ' (AI エージェント)' : ''}`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}/review` : null,
      };
    case 'post_published':
      return {
        text: `「${str(d.title)}」が公開されました`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}` : null,
      };
    case 'post_delivered_by_agent':
      return {
        text: `「${str(d.title)}」を AI エージェントがほかのサーバーと RSS に前倒しで配信しました`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}/review` : null,
      };
    case 'delegated_edit':
      return {
        text: `「${str(d.title)}」が委任先のメンバーによって編集されました (r${typeof d.revisionNumber === 'number' ? d.revisionNumber : '?'})`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}/revisions` : null,
      };
    case 'syndication_request':
      return {
        text: `${str(d.authorName)} (${str(d.authorHandle)}) から「${str(d.title)}」の掲載申請が届きました`,
        href: n.blogId ? `/dashboard/blogs/${n.blogId}/federation` : null,
      };
    case 'syndication_accepted':
    case 'syndication_rejected':
    case 'syndication_withdrawn':
      return {
        text: `「${str(d.title)}」: ${str(d.orgName)} (${str(d.orgHandle)}) が${
          n.kind === 'syndication_accepted'
            ? '掲載しました'
            : n.kind === 'syndication_rejected'
              ? '掲載を見送りました'
              : '掲載を取り下げました'
        }`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}/syndication` : null,
      };
    case 'report_created':
      return {
        text: `${str(d.title) ? `「${str(d.title)}」` : 'コンテンツ'}が通報されました`,
        href: '/admin/moderation',
      };
    case 'post_unpublished_by_admin':
      return {
        text: `「${str(d.title)}」は通報を受けてインスタンスの管理者が非公開にしました`,
        href: n.subjectId ? `/dashboard/posts/${n.subjectId}` : null,
      };
    case 'edit_grant_received':
      return {
        text: `${str(d.grantorName)} (${str(d.grantorHandle)}) から「${str(d.title)}」の編集を任されました`,
        href: str(d.grantId) ? `/dashboard/remote/${str(d.grantId)}` : null,
      };
    default:
      return { text: str(d.message) || n.kind, href: null };
  }
}

export function NotificationsPanel() {
  const notifications = useResource('notifications', () =>
    api<{ items: NotificationJson[]; unreadCount: number }>('/api/notifications?limit=20'),
  );
  const invitations = useResource('org-invitations', () =>
    api<{ invitations: InvitationJson[] }>('/api/org-invitations'),
  );
  const [error, setError] = useState<string | null>(null);

  const markAll = async () => {
    try {
      await api('/api/notifications/read', { method: 'POST', json: {} });
      await notifications.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const respond = async (id: string, accept: boolean) => {
    setError(null);
    try {
      await api(`/api/org-invitations/${id}/${accept ? 'accept' : 'decline'}`, { method: 'POST' });
      if (accept) window.location.reload();
      else await invitations.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const items = notifications.data?.items ?? [];
  const pendingInvites = invitations.data?.invitations ?? [];
  const unread = notifications.data?.unreadCount ?? 0;

  return (
    <section className="dash-panel">
      <div className="dash-row">
        <h2>通知{unread > 0 && ` (${unread})`}</h2>
        {unread > 0 && (
          <button type="button" onClick={() => void markAll()}>
            すべて既読にする
          </button>
        )}
      </div>
      <ErrorText error={error ?? notifications.error ?? invitations.error} />
      {pendingInvites.length > 0 && (
        <ul className="dash-list">
          {pendingInvites.map(({ invitation, org }) => (
            <li key={invitation.id}>
              <div className="dash-row">
                <span>
                  <strong>{org.displayName}</strong> (@{org.handle}) から
                  {ORG_ROLE[invitation.role] ?? invitation.role}としての招待
                </span>
                <span className="dash-row">
                  <button
                    type="button"
                    className="dash-primary"
                    onClick={() => void respond(invitation.id, true)}
                  >
                    参加する
                  </button>
                  <button type="button" onClick={() => void respond(invitation.id, false)}>
                    断る
                  </button>
                </span>
              </div>
              <span className="dash-muted dash-small">
                期限 {formatDateTime(invitation.expiresAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {items.length === 0 ? (
        <p className="dash-muted dash-small">通知はありません。</p>
      ) : (
        <ul className="dash-list">
          {items.map((n) => {
            const { text, href } = describe(n);
            return (
              <li key={n.id} data-unread={n.readAt ? undefined : 'true'}>
                <span className="dash-small">
                  {!n.readAt && <strong>● </strong>}
                  {href ? <a href={href}>{text}</a> : text}
                </span>
                <span className="dash-muted dash-small"> {formatDateTime(n.createdAt)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
