'use client';

import { useState, type FormEvent } from 'react';
import { Link } from 'waku';
import { api, errorMessage } from './api.ts';
import { useResource } from './hooks.ts';
import type { MyBlogJson } from './types.ts';
import { NotificationsPanel } from './notifications-panel.tsx';
import { ErrorText } from './ui.tsx';

const ROLE_LABELS: Record<MyBlogJson['role'], string> = {
  owner: 'オーナー',
  admin: '管理者',
  editor: '編集者',
  author: '執筆者',
};

const field = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function CreateBlogForm({ kind, onCreated }: { kind: 'user' | 'org'; onCreated: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setPending(true);
    setError(null);
    try {
      await api('/api/blogs', {
        method: 'POST',
        json: {
          kind,
          handle: field(form, 'handle'),
          displayName: field(form, 'displayName'),
          title: field(form, 'title'),
          description: field(form, 'description') || null,
        },
      });
      formElement.reset();
      onCreated();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <form className="dash-form" onSubmit={onSubmit}>
      <label>
        ハンドル (URL の @handle になります)
        <input name="handle" required pattern="[A-Za-z0-9_]{1,30}" autoComplete="off" />
      </label>
      <label>
        {kind === 'org' ? 'Org の表示名' : '表示名'}
        <input name="displayName" required maxLength={100} />
      </label>
      <label>
        ブログのタイトル
        <input name="title" required maxLength={200} />
      </label>
      <label>
        説明 (任意)
        <input name="description" maxLength={2000} />
      </label>
      <ErrorText error={error} />
      <div>
        <button type="submit" className="dash-primary" disabled={pending}>
          {kind === 'org' ? 'Org とブログを作成' : 'ブログを作成'}
        </button>
      </div>
    </form>
  );
}

export function DashboardHome() {
  const blogs = useResource('blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
  const list = blogs.data?.blogs ?? [];
  const hasOwn = list.some((b) => b.actor.kind === 'user');

  return (
    <>
      <NotificationsPanel />
      <section className="dash-form">
        <h1>ブログ</h1>
        <ErrorText error={blogs.error} />
        {blogs.loading && !blogs.data ? (
          <p className="dash-muted">読み込み中…</p>
        ) : list.length === 0 ? (
          <p className="dash-muted">まだブログがありません。下のフォームから作成してください。</p>
        ) : (
          <div className="dash-grid">
            {list.map(({ blog, actor, role }) => (
              <Link key={blog.id} to={`/dashboard/blogs/${blog.id}`} className="dash-panel">
                <div className="dash-row">
                  <h2>{blog.title}</h2>
                </div>
                <span className="dash-muted dash-small">
                  @{actor.handle} ・ {actor.kind === 'org' ? 'Org' : '個人'} ・ {ROLE_LABELS[role]}
                </span>
                {blog.description && <span className="dash-small">{blog.description}</span>}
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="dash-grid">
        {!hasOwn && blogs.data && (
          <section className="dash-panel">
            <h2>自分のブログを作成</h2>
            <CreateBlogForm kind="user" onCreated={() => void blogs.reload()} />
          </section>
        )}
        <section className="dash-panel">
          <h2>Org を作成</h2>
          <p className="dash-muted dash-small">
            チームで書くためのブログです。作成者はオーナーになり、あとからメンバーを招待できます。
          </p>
          <CreateBlogForm kind="org" onCreated={() => void blogs.reload()} />
        </section>
      </div>
    </>
  );
}

export { ROLE_LABELS };
