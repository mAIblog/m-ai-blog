'use client';

import { useState } from 'react';
import type { RevisionDisplayLevel } from '@m-ai-blog/core';
import { api, errorMessage } from './api.ts';
import { effectiveNote, inheritedLevel, levelOptions, parseLevelValue } from './display-options.ts';
import { useResource } from './hooks.ts';
import type { BlogDisplayJson, InstanceDisplayJson, PostDisplayJson } from './types.ts';
import { ErrorText } from './ui.tsx';

type Target = { kind: 'blog'; blogId: string } | { kind: 'post'; postId: string; blogId: string };

interface Loaded {
  instance: InstanceDisplayJson;
  blog: BlogDisplayJson;
  post: PostDisplayJson | null;
}

const flagValue = (v: boolean | null): string => (v === null ? '' : v ? 'on' : 'off');
const parseFlag = (v: string): boolean | null => (v === '' ? null : v === 'on');

/** Revision display settings for a blog or a post (design §4.2). */
export function RevisionDisplayForm({ target, canEdit }: { target: Target; canEdit: boolean }) {
  const key = target.kind === 'blog' ? `blog:${target.blogId}` : `post:${target.postId}`;
  const settings = useResource<Loaded>(key, async () => {
    const [instance, blog, post] = await Promise.all([
      api<InstanceDisplayJson>('/api/settings/revision-display'),
      api<BlogDisplayJson>(`/api/settings/revision-display/blogs/${target.blogId}`),
      target.kind === 'post'
        ? api<PostDisplayJson>(`/api/settings/revision-display/posts/${target.postId}`)
        : Promise.resolve(null),
    ]);
    return { instance, blog, post };
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const data = settings.data;
  if (!data) {
    return settings.error ? <ErrorText error={settings.error} /> : <p className="dash-muted">…</p>;
  }

  const current = target.kind === 'post' ? data.post! : data.blog;
  const inherited = inheritedLevel(
    { default: data.instance.default, cap: data.instance.cap },
    target.kind === 'post' ? data.blog.level : null,
  );
  const options = levelOptions({ allowedLevels: current.allowedLevels, inherited });
  const overCap = current.level !== null && !current.allowedLevels.includes(current.level);

  const save = async (patch: Record<string, unknown>) => {
    setPending(true);
    setError(null);
    try {
      const path =
        target.kind === 'blog'
          ? `/api/settings/revision-display/blogs/${target.blogId}`
          : `/api/settings/revision-display/posts/${target.postId}`;
      await api(path, { method: 'PUT', json: patch });
      await settings.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  const onLevel = (value: string) => {
    const level: RevisionDisplayLevel | null = parseLevelValue(value);
    void save({ level });
  };

  return (
    <div className="dash-form">
      <label>
        {target.kind === 'blog' ? 'ブログのリビジョン表示' : 'この記事のリビジョン表示'}
        <select
          value={current.level ?? ''}
          disabled={!canEdit || pending}
          onChange={(e) => onLevel(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.value || 'inherit'} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <span className="dash-small dash-muted">
        {effectiveNote(current.effective)} ・ インスタンスの上限: {current.cap}
      </span>
      {overCap && (
        <p className="dash-notice">
          保存済みの値が現在の上限を超えています。公開ページでは上限の値で表示されます。
        </p>
      )}
      {target.kind === 'blog' && (
        <div className="dash-row">
          <label>
            編集者の表示
            <select
              value={flagValue(data.blog.showEditor)}
              disabled={!canEdit || pending}
              onChange={(e) => void save({ showEditor: parseFlag(e.target.value) })}
            >
              <option value="">
                上位に従う (現在: {data.instance.showEditor ? '表示' : '非表示'})
              </option>
              <option value="on">表示する</option>
              <option value="off">表示しない</option>
            </select>
          </label>
          <label>
            AI 関与の表示
            <select
              value={flagValue(data.blog.showAiInvolvement)}
              disabled={!canEdit || pending}
              onChange={(e) => void save({ showAiInvolvement: parseFlag(e.target.value) })}
            >
              <option value="">
                上位に従う (現在: {data.instance.showAiInvolvement ? '表示' : '非表示'})
              </option>
              <option value="on">表示する</option>
              <option value="off">表示しない</option>
            </select>
          </label>
        </div>
      )}
      <ErrorText error={error} />
    </div>
  );
}
