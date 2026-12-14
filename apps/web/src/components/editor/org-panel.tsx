'use client';

import { useState, type FormEvent } from 'react';
import { api, errorMessage } from './api.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import { ErrorText } from './ui.tsx';

type OrgRole = 'owner' | 'admin' | 'editor' | 'author';

interface OrgViewJson {
  org: {
    blogId: string;
    handle: string;
    displayName: string;
    summary: string | null;
    avatarAssetId: string | null;
    avatarUrl: string | null;
    showPostAuthor: boolean;
  };
  myRole: OrgRole;
  members: Array<{ userId: string; name: string; email: string; role: OrgRole; createdAt: string }>;
  invitations: Array<{
    id: string;
    email: string | null;
    invitedUserId: string | null;
    role: OrgRole;
    expiresAt: string;
  }> | null;
}

interface AssetJson {
  id: string;
  mime: string;
  filename: string | null;
  status: string;
}

const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'オーナー',
  admin: '管理者',
  editor: '編集者',
  author: '執筆者',
};
const RANK: Record<OrgRole, number> = { owner: 4, admin: 3, editor: 2, author: 1 };

const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v.trim() : '';
};

/** Roles the viewer may assign to someone currently holding `target`. */
function assignable(me: OrgRole, target: OrgRole): OrgRole[] {
  if (me === 'owner') return ['owner', 'admin', 'editor', 'author'];
  if (me === 'admin' && RANK[target] < RANK.admin) return ['admin', 'editor', 'author'];
  return [];
}

export function OrgPanel({ blogId }: { blogId: string }) {
  const view = useResource(`org:${blogId}`, () => api<OrgViewJson>(`/api/blogs/${blogId}/org`));
  const me = useResource('me', () => api<{ user: { id: string } }>('/api/me'));
  const viewerId = me.data?.user.id ?? null;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!view.data) return <ErrorText error={view.error} />;
  const { org, myRole, members, invitations } = view.data;
  const canManage = RANK[myRole] >= RANK.admin;

  const run = async (label: string, action: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(label);
      await view.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <>
      {canManage && (
        <OrgSettingsForm blogId={blogId} org={org} myRole={myRole} onSaved={view.reload} />
      )}
      <section className="dash-panel">
        <h2>メンバー</h2>
        <ul className="dash-list">
          {members.map((m) => {
            const self = m.userId === viewerId;
            const options = self
              ? (['owner', 'admin', 'editor', 'author'] as OrgRole[]).filter(
                  (r) => RANK[r] <= RANK[m.role],
                )
              : assignable(myRole, m.role);
            return (
              <li key={m.userId}>
                <div className="dash-row">
                  <span>
                    {m.name} <span className="dash-muted dash-small">{m.email}</span>
                  </span>
                  <span className="dash-row">
                    {options.length > 1 ? (
                      <select
                        aria-label={`${m.name} のロール`}
                        value={m.role}
                        onChange={(e) =>
                          void run('ロールを変更しました。', () =>
                            api(`/api/blogs/${blogId}/members/${m.userId}`, {
                              method: 'PATCH',
                              json: { role: e.target.value },
                            }),
                          )
                        }
                      >
                        {options.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="dash-badge">{ROLE_LABELS[m.role]}</span>
                    )}
                    {self ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`@${org.handle} から脱退しますか?`)) return;
                          void run('脱退しました。', () =>
                            api(`/api/blogs/${blogId}/leave`, { method: 'POST' }),
                          ).then(() => window.location.assign('/dashboard'));
                        }}
                      >
                        脱退
                      </button>
                    ) : (
                      assignable(myRole, m.role).length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!window.confirm(`${m.name} を Org から外しますか?`)) return;
                            void run('メンバーを外しました。', () =>
                              api(`/api/blogs/${blogId}/members/${m.userId}`, { method: 'DELETE' }),
                            );
                          }}
                        >
                          外す
                        </button>
                      )
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        {notice && <p className="dash-small">{notice}</p>}
        <ErrorText error={error} />
      </section>
      {canManage && (
        <section className="dash-panel">
          <h2>メンバーを招待</h2>
          <p className="dash-muted dash-small">
            登録済みのユーザーには招待の通知が届き、承諾すると参加します。未登録のアドレスには登録用の招待リンクを発行します
            (メールは送信されないので、リンクを本人に伝えてください)。
          </p>
          <InviteForm blogId={blogId} myRole={myRole} onInvited={view.reload} />
          {invitations && invitations.length > 0 && (
            <>
              <h3 className="dash-small">承諾待ちの招待</h3>
              <ul className="dash-list">
                {invitations.map((i) => (
                  <li key={i.id} className="dash-row">
                    <span className="dash-small">
                      {i.email ??
                        members.find((m) => m.userId === i.invitedUserId)?.name ??
                        '登録済みユーザー'}{' '}
                      ・ {ROLE_LABELS[i.role]} ・ 期限 {formatDateTime(i.expiresAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void run('招待を取り消しました。', () =>
                          api(`/api/blogs/${blogId}/invitations/${i.id}`, { method: 'DELETE' }),
                        )
                      }
                    >
                      取り消す
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}

function InviteForm({
  blogId,
  myRole,
  onInvited,
}: {
  blogId: string;
  myRole: OrgRole;
  onInvited: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError(null);
    setMessage(null);
    setLink(null);
    try {
      const res = await api<{ signupPath: string | null }>(`/api/blogs/${blogId}/members`, {
        method: 'POST',
        json: { email: text(form, 'email'), role: text(form, 'role') },
      });
      if (res.signupPath) {
        setLink(new URL(res.signupPath, window.location.origin).toString());
        setMessage(
          '未登録のアドレスです。この登録リンクを本人に伝えてください (再表示できません)。',
        );
      } else {
        setMessage('招待を送りました。相手が承諾すると参加します。');
      }
      formElement.reset();
      await onInvited();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <form className="dash-form" onSubmit={onSubmit}>
      <div className="dash-row">
        <label>
          メールアドレス
          <input name="email" type="email" required />
        </label>
        <label>
          ロール
          <select name="role" defaultValue="author">
            <option value="author">執筆者 (自分の記事のみ編集)</option>
            <option value="editor">編集者 (承認できる)</option>
            <option value="admin">管理者</option>
            {myRole === 'owner' && <option value="owner">オーナー</option>}
          </select>
        </label>
        <button type="submit">招待</button>
      </div>
      {message && <p className="dash-small">{message}</p>}
      {link && <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} />}
      <ErrorText error={error} />
    </form>
  );
}

function OrgSettingsForm({
  blogId,
  org,
  myRole,
  onSaved,
}: {
  blogId: string;
  org: OrgViewJson['org'];
  myRole: OrgRole;
  onSaved: () => Promise<void>;
}) {
  const assets = useResource(`assets:${blogId}`, () =>
    api<{ assets: AssetJson[] }>(`/api/assets?blogId=${encodeURIComponent(blogId)}`),
  );
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const images = (assets.data?.assets ?? []).filter(
    (a) => a.status === 'ready' && a.mime.startsWith('image/'),
  );

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    setSaved(false);
    try {
      await api(`/api/blogs/${blogId}/org`, {
        method: 'PATCH',
        json: {
          displayName: text(form, 'displayName'),
          summary: text(form, 'summary') || null,
          avatarAssetId: text(form, 'avatarAssetId') || null,
          showPostAuthor: form.get('showPostAuthor') === 'on',
          ...(myRole === 'owner' && { handle: text(form, 'handle') }),
        },
      });
      setSaved(true);
      await onSaved();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <section className="dash-panel">
      <h2>Org の設定</h2>
      <form className="dash-form" onSubmit={onSubmit}>
        <label>
          ハンドル{myRole !== 'owner' && ' (オーナーのみ変更可)'}
          <input
            name="handle"
            defaultValue={org.handle}
            pattern="[A-Za-z0-9_]{1,30}"
            disabled={myRole !== 'owner'}
            required
          />
        </label>
        <label>
          名前
          <input name="displayName" defaultValue={org.displayName} required maxLength={100} />
        </label>
        <label>
          説明
          <textarea name="summary" defaultValue={org.summary ?? ''} maxLength={2000} rows={3} />
        </label>
        <label>
          アイコン (このブログにアップロード済みの画像から選択)
          <select name="avatarAssetId" defaultValue={org.avatarAssetId ?? ''}>
            <option value="">なし</option>
            {images.map((a) => (
              <option key={a.id} value={a.id}>
                {a.filename ?? a.id}
              </option>
            ))}
          </select>
        </label>
        {org.avatarUrl && <img src={org.avatarUrl} alt="" width={64} height={64} />}
        <label>
          <input type="checkbox" name="showPostAuthor" defaultChecked={org.showPostAuthor} />{' '}
          公開記事に執筆したメンバーを表示する
        </label>
        <ErrorText error={error} />
        {saved && <p className="dash-small">保存しました。</p>}
        <div>
          <button type="submit" className="dash-primary">
            保存
          </button>
        </div>
      </form>
    </section>
  );
}
