'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { InstanceRole, InviteState, UserStatus } from '@m-ai-blog/core';
import { adminCall, type Status } from './admin-api.ts';

interface UserJson {
  id: string;
  name: string;
  email: string;
  role: InstanceRole;
  status: UserStatus;
  createdAt: string;
}

interface InviteJson {
  id: string;
  email: string | null;
  role: InstanceRole;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string;
  source: 'admin' | 'org';
  note: string | null;
  state: InviteState;
}

const STATUS_LABEL: Record<UserStatus, string> = {
  active: '有効',
  pending: '承認待ち',
  suspended: '停止中',
};

const INVITE_STATE_LABEL: Record<InviteState, string> = {
  active: '有効',
  expired: '期限切れ',
  revoked: '失効',
  used_up: '使用済み',
};

const fmt = (iso: string) => new Date(iso).toLocaleString('ja-JP');

function StatusLine({ status }: { status: Status }) {
  return status ? (
    <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
      {status.text}
    </p>
  ) : null;
}

export function UserAdmin({ viewerId }: { viewerId: string }) {
  const [filter, setFilter] = useState<UserStatus | 'all'>('all');
  const [users, setUsers] = useState<UserJson[] | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [status, setStatus] = useState<Status>(null);

  const fetchUsers = useCallback(() => {
    const query = filter === 'all' ? '' : `?status=${filter}`;
    return adminCall<{ users: UserJson[]; pendingCount: number }>(`/api/admin/users${query}`);
  }, [filter]);

  const show = (res: { users: UserJson[]; pendingCount: number }) => {
    setUsers(res.users);
    setPendingCount(res.pendingCount);
  };
  const fail = (error: unknown) => setStatus({ kind: 'error', text: (error as Error).message });

  const load = () => fetchUsers().then(show, fail);

  useEffect(() => {
    let current = true;
    fetchUsers().then(
      (res) => {
        if (!current) return;
        setUsers(res.users);
        setPendingCount(res.pendingCount);
      },
      (error: unknown) => {
        if (current) setStatus({ kind: 'error', text: (error as Error).message });
      },
    );
    return () => {
      current = false;
    };
  }, [fetchUsers]);

  const act = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
      setStatus({ kind: 'ok', text: label });
      await load();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  const patch = (id: string, body: object) =>
    adminCall(`/api/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

  return (
    <div className="admin-grid">
      <section className="admin-panel">
        <h2 className="admin-panel-title">ユーザー</h2>
        <div className="actions">
          {(['all', 'pending', 'active', 'suspended'] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={filter === f ? 'button primary' : 'button'}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'すべて' : STATUS_LABEL[f]}
              {f === 'pending' && pendingCount > 0 && ` (${pendingCount})`}
            </button>
          ))}
        </div>
        {!users ? (
          <p className="muted">読み込み中…</p>
        ) : users.length === 0 ? (
          <p className="muted">該当するユーザーはいません。</p>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>名前</th>
                <th>メール</th>
                <th>ロール</th>
                <th>状態</th>
                <th>登録</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.id === viewerId;
                return (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td>
                      <select
                        value={u.role}
                        disabled={self || u.status === 'pending'}
                        aria-label={`${u.name} のロール`}
                        onChange={(e) =>
                          void act('ロールを変更しました。', () =>
                            patch(u.id, { role: e.target.value }),
                          )
                        }
                      >
                        <option value="member">メンバー</option>
                        <option value="admin">管理者</option>
                      </select>
                    </td>
                    <td>
                      <span className="badge">{STATUS_LABEL[u.status]}</span>
                    </td>
                    <td className="small">{fmt(u.createdAt)}</td>
                    <td>
                      <div className="actions">
                        {u.status === 'pending' && (
                          <>
                            <button
                              type="button"
                              className="button primary"
                              onClick={() =>
                                void act('承認しました。', () =>
                                  adminCall(`/api/admin/users/${u.id}/approve`, { method: 'POST' }),
                                )
                              }
                            >
                              承認
                            </button>
                            <button
                              type="button"
                              className="button danger"
                              onClick={() => {
                                if (!window.confirm(`${u.email} の申請を却下して削除しますか?`))
                                  return;
                                void act('却下しました。', () =>
                                  adminCall(`/api/admin/users/${u.id}/reject`, { method: 'POST' }),
                                );
                              }}
                            >
                              却下
                            </button>
                          </>
                        )}
                        {u.status === 'active' && !self && (
                          <button
                            type="button"
                            className="button danger"
                            onClick={() => {
                              if (
                                !window.confirm(
                                  `${u.name} を停止しますか? ログイン中のセッションも切れます。`,
                                )
                              )
                                return;
                              void act('停止しました。', () =>
                                patch(u.id, { status: 'suspended' }),
                              );
                            }}
                          >
                            停止
                          </button>
                        )}
                        {u.status === 'suspended' && (
                          <button
                            type="button"
                            className="button"
                            onClick={() =>
                              void act('停止を解除しました。', () =>
                                patch(u.id, { status: 'active' }),
                              )
                            }
                          >
                            停止を解除
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <StatusLine status={status} />
      </section>
      <InvitePanel />
    </div>
  );
}

type InviteEmailDelivery = 'sent' | 'logged' | 'rate_limited' | 'failed';

const EMAIL_DELIVERY_TEXT: Record<InviteEmailDelivery, string> = {
  sent: '招待メールを送りました。',
  logged:
    'このインスタンスはメールを送らない設定のため、招待メールはサーバーのログに出力しました。下のリンクを直接渡してください。',
  rate_limited:
    'このアドレスには少し前にメールを送ったため、今回は送りませんでした。下のリンクを直接渡してください。',
  failed: '招待メールを送れませんでした。下のリンクを直接渡してください。',
};

const fetchInvites = () => adminCall<{ invites: InviteJson[] }>('/api/admin/invites');

function InvitePanel() {
  const [invites, setInvites] = useState<InviteJson[] | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    fetchInvites().then(
      (res) => setInvites(res.invites),
      (error: unknown) => setStatus({ kind: 'error', text: (error as Error).message }),
    );

  useEffect(() => {
    let current = true;
    fetchInvites().then(
      (res) => {
        if (current) setInvites(res.invites);
      },
      (error: unknown) => {
        if (current) setStatus({ kind: 'error', text: (error as Error).message });
      },
    );
    return () => {
      current = false;
    };
  }, []);

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formElement = e.currentTarget;
    const form = new FormData(formElement);
    const text = (name: string) => {
      const v = form.get(name);
      return typeof v === 'string' ? v.trim() : '';
    };
    const uses = text('maxUses');
    setBusy(true);
    try {
      const sendEmail = form.get('sendEmail') === 'on' && Boolean(text('email'));
      const res = await adminCall<{ path: string; emailDelivery?: InviteEmailDelivery }>(
        '/api/admin/invites',
        {
          method: 'POST',
          body: JSON.stringify({
            email: text('email') || null,
            role: text('role') || 'member',
            maxUses: uses === 'unlimited' ? null : Number(uses),
            expiresInHours: Number(text('expiresInHours')),
            note: text('note') || null,
            sendEmail,
          }),
        },
      );
      setCreated(new URL(res.path, window.location.origin).toString());
      setStatus(
        res.emailDelivery
          ? {
              kind: res.emailDelivery === 'sent' || res.emailDelivery === 'logged' ? 'ok' : 'error',
              text: EMAIL_DELIVERY_TEXT[res.emailDelivery],
            }
          : null,
      );
      formElement.reset();
      await load();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await adminCall(`/api/admin/invites/${id}`, { method: 'DELETE' });
      await load();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">招待リンク</h2>
      <form className="form" onSubmit={create}>
        <label>
          メールアドレス (任意。指定するとこのアドレスでだけ使えます)
          <input name="email" type="email" maxLength={320} />
        </label>
        <label>
          付与するロール
          <select name="role" defaultValue="member">
            <option value="member">メンバー</option>
            <option value="admin">管理者</option>
          </select>
        </label>
        <label>
          使用回数
          <select name="maxUses" defaultValue="1">
            <option value="1">1 回限り</option>
            <option value="5">5 回まで</option>
            <option value="20">20 回まで</option>
            <option value="unlimited">期限まで無制限</option>
          </select>
        </label>
        <label>
          有効期限
          <select name="expiresInHours" defaultValue="168">
            <option value="24">1 日</option>
            <option value="168">7 日</option>
            <option value="720">30 日</option>
          </select>
        </label>
        <label>
          メモ (任意)
          <input name="note" maxLength={500} />
        </label>
        <label className="check">
          <input type="checkbox" name="sendEmail" />
          <span>
            招待リンクをメールで送る{' '}
            <span className="muted small">
              (メールアドレスを指定したときだけ。メモは送りません)
            </span>
          </span>
        </label>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            招待リンクを発行
          </button>
        </div>
      </form>
      {created && (
        <div className="notice" role="status">
          <p>招待リンクを発行しました。この画面を離れると再表示できません。</p>
          <input readOnly value={created} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
      {invites && invites.length > 0 && (
        <table className="admin-table">
          <thead>
            <tr>
              <th>宛先</th>
              <th>ロール</th>
              <th>使用</th>
              <th>期限</th>
              <th>状態</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {invites.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.email ?? '誰でも'}
                  {i.source === 'org' && <span className="muted small"> (Org 招待)</span>}
                  {i.note && <div className="muted small">{i.note}</div>}
                </td>
                <td>{i.role === 'admin' ? '管理者' : 'メンバー'}</td>
                <td>
                  {i.usedCount} / {i.maxUses ?? '∞'}
                </td>
                <td className="small">{fmt(i.expiresAt)}</td>
                <td>
                  <span className="badge">{INVITE_STATE_LABEL[i.state]}</span>
                </td>
                <td>
                  {i.state === 'active' && (
                    <button
                      type="button"
                      className="button danger"
                      onClick={() => void revoke(i.id)}
                    >
                      失効
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <StatusLine status={status} />
    </section>
  );
}
