'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'waku';
import { api, errorMessage, isApiError } from './api.ts';
import { publicPostPath } from './format.ts';
import { useResource } from './hooks.ts';
import { usePostData } from './post-data.ts';
import { PostNav } from './post-nav.tsx';
import type { PostJson, PostStatus } from './types.ts';
import { ErrorText, StatusBadge } from './ui.tsx';

// Client side of the i18n plugin: the language of a post and its translated versions.

const I18N_API = '/api/plugins/i18n';

interface VersionJson {
  postId: string;
  locale: string;
  source: boolean;
  slug: string;
  status: PostStatus;
  title: string;
  published: boolean;
}

interface OverviewJson {
  postId: string;
  locale: string | null;
  effectiveLocale: string;
  translationGroupId: string | null;
  versions: VersionJson[];
  locales: string[];
  defaultLocale: string;
}

const REASONS: Record<string, string> = {
  invalid_locale: '言語タグの形式が正しくありません (例: en, zh-Hant)。',
  locale_not_enabled: 'この言語は、インスタンスの設定で翻訳に使えるようになっていません。',
  locale_taken: 'この言語のバージョンはすでにあります。',
  same_locale: '元の記事と同じ言語です。別の言語を選んでください。',
};

const i18nError = (error: unknown): string =>
  (isApiError(error) && error.reason && REASONS[error.reason]) || errorMessage(error);

function languageLabel(locale: string): string {
  try {
    const name = new Intl.DisplayNames(['ja'], { type: 'language' }).of(locale);
    return name && name !== locale ? `${name} (${locale})` : locale;
  } catch {
    return locale;
  }
}

function LocaleForm({
  data,
  canWrite,
  reload,
}: {
  data: OverviewJson;
  canWrite: boolean;
  reload: () => Promise<void>;
}) {
  const [locale, setLocale] = useState(data.effectiveLocale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = [...new Set([data.effectiveLocale, ...data.locales])];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`${I18N_API}/posts/${data.postId}/locale`, { method: 'PUT', json: { locale } });
      await reload();
    } catch (err) {
      setError(i18nError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dash-panel">
      <h2>この記事の言語</h2>
      <p className="dash-muted dash-small">
        {data.locale
          ? `${languageLabel(data.locale)} として登録されています。`
          : `未設定のため、既定の言語 (${languageLabel(data.defaultLocale)}) として扱います。`}
      </p>
      {canWrite && (
        <form className="dash-row" onSubmit={(e) => void submit(e)}>
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            aria-label="この記事の言語"
          >
            {options.map((l) => (
              <option key={l} value={l}>
                {languageLabel(l)}
              </option>
            ))}
          </select>
          <button type="submit" disabled={busy || locale === data.locale}>
            保存
          </button>
        </form>
      )}
      <ErrorText error={error} />
    </section>
  );
}

function Versions({ data, handle }: { data: OverviewJson; handle: string | null }) {
  if (data.versions.length < 2) {
    return (
      <section className="dash-panel">
        <h2>翻訳バージョン</h2>
        <p className="dash-muted dash-small">まだ翻訳バージョンはありません。</p>
      </section>
    );
  }
  return (
    <section className="dash-panel">
      <h2>翻訳バージョン</h2>
      <p className="dash-muted dash-small">
        各言語のバージョンは独立した記事です。それぞれレビューと承認を経て公開されます。公開済みのバージョンは記事ページで言語を切り替えられます。
      </p>
      <ul className="dash-list">
        {data.versions.map((v) => (
          <li key={v.postId}>
            <div>
              <a href={`/dashboard/posts/${v.postId}`}>{v.title || '(無題)'}</a>
              <span className="dash-small dash-muted">
                {languageLabel(v.locale)}
                {v.source ? ' ・ 元の記事' : ''}
                {v.postId === data.postId ? ' ・ この記事' : ''}
              </span>
            </div>
            <div className="dash-actions">
              <StatusBadge status={v.status} />
              {v.published && handle && (
                <a href={publicPostPath(handle, v.slug)} className="dash-small">
                  公開ページ
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CreateTranslation({ data, post }: { data: OverviewJson; post: PostJson }) {
  const router = useRouter();
  const taken = new Set(data.versions.map((v) => v.locale));
  if (taken.size === 0) taken.add(data.effectiveLocale);
  const choices = data.locales.filter((l) => !taken.has(l));
  const [locale, setLocale] = useState(choices[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api<{ post: PostJson }>(`${I18N_API}/posts/${post.id}/translations`, {
        method: 'POST',
        json: { locale: locale.trim() },
      });
      void router.push(`/dashboard/posts/${created.post.id}`);
    } catch (err) {
      setError(i18nError(err));
      setBusy(false);
    }
  };

  return (
    <section className="dash-panel">
      <h2>翻訳バージョンを作成</h2>
      <p className="dash-muted dash-small">
        元の記事の本文を複製した下書きを作ります。翻訳して保存し、ふだんの記事と同じようにレビューを依頼してください。AI
        エージェントからは MCP の translate_post で同じ下書きを作れます。
      </p>
      <form className="dash-row" onSubmit={(e) => void submit(e)}>
        {data.locales.length > 0 ? (
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            aria-label="翻訳する言語"
            disabled={choices.length === 0}
          >
            {choices.map((l) => (
              <option key={l} value={l}>
                {languageLabel(l)}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            placeholder="en"
            aria-label="翻訳する言語 (BCP 47 の言語タグ)"
            required
          />
        )}
        <button type="submit" className="dash-primary" disabled={busy || !locale.trim()}>
          翻訳バージョンを作成
        </button>
      </form>
      {data.locales.length > 0 && choices.length === 0 && (
        <p className="dash-muted dash-small">設定されたすべての言語のバージョンがあります。</p>
      )}
      <ErrorText error={error} />
    </section>
  );
}

export function TranslationPanel({ postId }: { postId: string }) {
  const post = usePostData(postId);
  const overview = useResource(`translations:${postId}`, () =>
    api<OverviewJson>(`${I18N_API}/posts/${encodeURIComponent(postId)}`),
  );
  if (post.error) return <ErrorText error={post.error} />;
  if (!post.data) return <p className="dash-muted">読み込み中…</p>;
  // Authors may only change their own posts; the server has the final say.
  const canWrite = post.data.role !== null;

  return (
    <>
      <PostNav post={post.data.post} current="translations" handle={post.data.actor.handle} />
      <h1>{post.data.revision.title || '(無題)'}</h1>
      {overview.error ? (
        <p className="dash-error" role="alert">
          翻訳の情報を読み込めませんでした。多言語 (i18n) プラグインが有効か確認してください。
        </p>
      ) : !overview.data ? (
        <p className="dash-muted">読み込み中…</p>
      ) : (
        <>
          <div className="dash-pair">
            <LocaleForm data={overview.data} canWrite={canWrite} reload={overview.reload} />
            {post.data.role !== null && (
              <CreateTranslation data={overview.data} post={post.data.post} />
            )}
          </div>
          <Versions data={overview.data} handle={post.data.actor.handle} />
        </>
      )}
    </>
  );
}
