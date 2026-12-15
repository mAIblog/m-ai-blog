'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'waku';
import { api, errorMessage, isApiError } from './api.ts';
import { formatDateTime } from './format.ts';
import { useResource } from './hooks.ts';
import { APPROVER_ROLES } from './post-data.ts';
import type { MyBlogJson } from './types.ts';
import { ErrorText } from './ui.tsx';

const API = '/api/plugins/zenn-import';

type Canonical = 'zenn' | 'self';
type SourceTab = 'github' | 'zip' | 'zenn' | 'markdown';

interface Warning {
  code: string;
  message: string;
}

interface ItemJson {
  index: number;
  kind: 'article' | 'book';
  slug: string;
  title: string;
  emoji: string | null;
  articleType: 'tech' | 'idea' | null;
  topics: string[];
  published: boolean;
  publishedAt: string | null;
  originalUrl: string | null;
  imageCount: number;
  warnings: Warning[];
  status: string;
  slugPlan: { slug: string; conflict: string; suggestion: string } | null;
  targetSlug: string | null;
  canonical: Canonical | null;
  postId: string | null;
  postStatus: string | null;
  error: string | null;
}

interface JobJson {
  id: string;
  blogId: string;
  source: { kind: string; label: string };
  zennUsername: string | null;
  status: 'fetching' | 'preview' | 'running' | 'done' | 'failed' | 'cancelled';
  total: number;
  fetched: number;
  processed: number;
  counts: Record<string, number>;
  warnings: Warning[];
  error: string | null;
  createdAt: string;
  defaults: { canonical: Canonical };
  items: ItemJson[];
}

interface ConfigJson {
  allowZennUsername: boolean;
  maxArticles: number;
  maxArchiveMb: number;
  defaultCanonical: Canonical;
  approveBatch: number;
}

interface JobSummaryJson {
  id: string;
  source: { kind: string; label: string };
  status: JobJson['status'];
  total: number;
  processed: number;
  createdAt: string;
}

const SOURCE_TABS: Array<[SourceTab, string]> = [
  ['github', 'GitHub リポジトリ'],
  ['zip', 'zip アップロード'],
  ['zenn', 'Zenn のユーザー名'],
  ['markdown', 'Markdown ファイル'],
];

const CONFLICT_LABELS: Record<string, string> = {
  exists: 'このブログに同じスラッグがあります',
  duplicate: '取り込み元で重複しています',
  reserved: '予約されたスラッグです',
  invalid: 'このブログでは使えないスラッグです',
};

const ITEM_STATUS: Record<string, string> = {
  pending: '本文を取得中',
  ready: '取り込めます',
  selected: '待機中',
  importing: '取り込み中',
  imported: '取り込み済み',
  approved: '承認済み',
  skipped: 'スキップ',
  failed: '失敗',
};

const POST_STATUS: Record<string, string> = {
  draft: '下書き',
  awaiting_approval: '承認待ち',
  approved: '承認済み',
};

const JOB_STATUS: Record<JobJson['status'], string> = {
  fetching: '記事を取得中',
  preview: 'プレビュー',
  running: '取り込み中',
  done: '完了',
  failed: '失敗',
  cancelled: '取り消し',
};

const hintOf = (error: unknown): string | null => {
  const hint = isApiError(error) ? error.body.details?.hint : null;
  return typeof hint === 'string' ? hint : null;
};

interface Choice {
  selected: boolean;
  slug: string;
  canonical: Canonical;
}

function initialChoices(job: JobJson): Record<number, Choice> {
  const choices: Record<number, Choice> = {};
  for (const item of job.items) {
    if (item.kind !== 'article') continue;
    const conflict = item.slugPlan?.conflict ?? 'none';
    choices[item.index] = {
      // Never overwrite: a colliding article starts unselected (skip) with a free slug ready.
      selected: item.status === 'ready' && conflict === 'none',
      slug:
        conflict === 'none'
          ? (item.slugPlan?.slug ?? item.slug)
          : (item.slugPlan?.suggestion ?? ''),
      canonical: job.defaults.canonical,
    };
  }
  return choices;
}

function SourceForm({
  blogId,
  config,
  onPreview,
}: {
  blogId: string;
  config: ConfigJson;
  onPreview: (job: JobJson) => void;
}) {
  const [tab, setTab] = useState<SourceTab>('github');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value.trim() : '';
    };
    setBusy(true);
    setError(null);
    setHint(null);
    try {
      let job: JobJson;
      if (tab === 'github') {
        job = await api<JobJson>(`${API}/previews`, {
          method: 'POST',
          json: {
            kind: 'github',
            blogId,
            url: text('url'),
            branch: text('branch') || null,
            zennUsername: text('zennUsername') || null,
          },
        });
      } else if (tab === 'zenn') {
        job = await api<JobJson>(`${API}/previews`, {
          method: 'POST',
          json: {
            kind: 'zenn',
            blogId,
            username: text('username'),
            confirmOwnArticles: form.get('confirm') === 'on',
          },
        });
      } else {
        const upload = new FormData();
        upload.set('blogId', blogId);
        const picked = form.get('file');
        if (!(picked instanceof File) || picked.size === 0)
          throw new Error('ファイルを選んでください');
        upload.set('file', picked);
        if (text('zennUsername')) upload.set('zennUsername', text('zennUsername'));
        job = await api<JobJson>(`${API}/previews`, { method: 'POST', body: upload });
      }
      onPreview(job);
    } catch (e) {
      setError(errorMessage(e));
      setHint(hintOf(e));
    } finally {
      setBusy(false);
    }
  };

  const usernameField = (
    <label>
      Zenn のユーザー名 (任意)
      <input name="zennUsername" placeholder="例: zenn_user" autoComplete="off" />
      <span className="dash-small dash-muted">
        指定すると元記事 (zenn.dev) の URL を canonical にできます
      </span>
    </label>
  );

  return (
    <section className="dash-panel dash-form">
      <h2>取り込み元</h2>
      <div className="dash-tabs" role="tablist">
        {SOURCE_TABS.filter(([key]) => key !== 'zenn' || config.allowZennUsername).map(
          ([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => {
                setTab(key);
                setError(null);
                setHint(null);
              }}
            >
              {label}
            </button>
          ),
        )}
      </div>
      <form className="dash-form" onSubmit={(e) => void submit(e)} key={tab}>
        {tab === 'github' && (
          <>
            <p className="dash-small dash-muted">
              Zenn の GitHub 連携 (zenn-cli 形式) の公開リポジトリを読み込みます。articles/ と
              images/ を取り込み、books/ は対象外です。
            </p>
            <label>
              リポジトリの URL
              <input name="url" required placeholder="https://github.com/owner/repo" />
            </label>
            <label>
              ブランチ (空欄ならデフォルトブランチ)
              <input name="branch" placeholder="main" autoComplete="off" />
            </label>
            {usernameField}
          </>
        )}
        {tab === 'zip' && (
          <>
            <p className="dash-small dash-muted">
              zenn-cli 形式のリポジトリを zip にしてアップロードします (最大 {config.maxArchiveMb}{' '}
              MB)。
            </p>
            <label>
              zip ファイル
              <input name="file" type="file" accept=".zip,application/zip" required />
            </label>
            {usernameField}
          </>
        )}
        {tab === 'zenn' && (
          <>
            <p className="dash-small dash-muted">
              Zenn の公開記事を読み込みます。Zenn の非公式 API を使うため、使えないときは GitHub
              連携のリポジトリから取り込んでください。
            </p>
            <label>
              Zenn のユーザー名
              <input name="username" required placeholder="zenn_user" autoComplete="off" />
            </label>
            <label className="dash-check">
              <input type="checkbox" name="confirm" required />
              これらは自分が書いた記事です (確認したことは監査ログに残ります)
            </label>
          </>
        )}
        {tab === 'markdown' && (
          <>
            <p className="dash-small dash-muted">
              zenn-cli の記事ファイル (articles/*.md) を 1
              件取り込みます。ファイル名がスラッグになります。
            </p>
            <label>
              Markdown ファイル
              <input name="file" type="file" accept=".md,.markdown,text/markdown" required />
            </label>
            {usernameField}
          </>
        )}
        <div className="dash-row">
          <button type="submit" className="dash-primary" disabled={busy}>
            {busy ? '読み込み中…' : 'プレビュー'}
          </button>
        </div>
      </form>
      <ErrorText error={error} />
      {hint && <p className="dash-notice dash-small">{hint}</p>}
    </section>
  );
}

function Warnings({ warnings }: { warnings: Warning[] }) {
  if (warnings.length === 0) return null;
  return (
    <ul className="dash-small dash-muted zenn-import-warnings">
      {warnings.map((w, i) => (
        <li key={`${w.code}-${i}`}>{w.message}</li>
      ))}
    </ul>
  );
}

function PreviewTable({
  job,
  onChange,
  onDiscard,
}: {
  job: JobJson;
  onChange: (job: JobJson) => void;
  onDiscard: () => void;
}) {
  // Only what the user changed; the rest follows the server (bodies of Zenn-username previews
  // arrive while the preview is open, turning pending articles into ready ones).
  const [overrides, setOverrides] = useState<Record<number, Partial<Choice>>>({});
  const [publishedAs, setPublishedAs] = useState<'review' | 'draft'>('review');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaults = initialChoices(job);
  const articles = job.items.filter((i) => i.kind === 'article');
  const choices: Record<number, Choice> = Object.fromEntries(
    articles.map((item) => {
      const choice = { ...defaults[item.index]!, ...overrides[item.index] };
      return [item.index, { ...choice, selected: item.status === 'ready' && choice.selected }];
    }),
  );
  const books = job.items.filter((i) => i.kind === 'book');
  const selected = articles.filter((i) => choices[i.index]?.selected);
  const set = (index: number, patch: Partial<Choice>) =>
    setOverrides((o) => ({ ...o, [index]: { ...o[index], ...patch } }));
  const setAll = (patch: Partial<Choice>) =>
    setOverrides((o) =>
      Object.fromEntries(articles.map((item) => [item.index, { ...o[item.index], ...patch }])),
    );

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<JobJson>(`${API}/jobs/${job.id}/run`, {
        method: 'POST',
        json: {
          items: selected.map((item) => {
            const choice = choices[item.index]!;
            return { index: item.index, slug: choice.slug || null, canonical: choice.canonical };
          }),
          publishedAs,
        },
      });
      onChange(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dash-panel dash-form">
      <div className="dash-row" style={{ justifyContent: 'space-between' }}>
        <h2>
          プレビュー: {job.source.label}
          {job.status === 'fetching' && (
            <span className="dash-small dash-muted">
              {' '}
              (本文を取得中 {job.fetched}/{job.total})
            </span>
          )}
        </h2>
        <button type="button" className="dash-small" onClick={onDiscard}>
          破棄
        </button>
      </div>
      <Warnings warnings={job.warnings} />
      {books.length > 0 && (
        <p className="dash-notice dash-small">
          本は未対応です ({books.map((b) => b.title).join('、')})。記事だけを取り込みます。
        </p>
      )}
      <div className="dash-row dash-small">
        <button type="button" onClick={() => setAll({ selected: true })}>
          すべて選択
        </button>
        <button type="button" onClick={() => setAll({ selected: false })}>
          選択を解除
        </button>
        <span>canonical をまとめて:</span>
        <button type="button" onClick={() => setAll({ canonical: 'zenn' })}>
          Zenn の元記事
        </button>
        <button type="button" onClick={() => setAll({ canonical: 'self' })}>
          このブログ
        </button>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="dash-table zenn-import-table">
          <thead>
            <tr>
              <th scope="col">取り込む</th>
              <th scope="col">記事</th>
              <th scope="col">状態</th>
              <th scope="col">公開日</th>
              <th scope="col">トピック</th>
              <th scope="col">画像</th>
              <th scope="col">スラッグ</th>
              <th scope="col">canonical</th>
            </tr>
          </thead>
          <tbody>
            {articles.map((item) => {
              const choice = choices[item.index];
              const conflict = item.slugPlan?.conflict ?? 'none';
              const ready = item.status === 'ready';
              return (
                <tr key={item.index}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${item.title} を取り込む`}
                      checked={choice?.selected ?? false}
                      disabled={!ready}
                      onChange={(e) => set(item.index, { selected: e.target.checked })}
                    />
                  </td>
                  <td>
                    <strong>
                      {item.emoji ? `${item.emoji} ` : ''}
                      {item.title}
                    </strong>
                    {item.articleType && (
                      <span className="dash-small dash-muted"> ({item.articleType})</span>
                    )}
                    {item.error && <p className="dash-error dash-small">{item.error}</p>}
                    <Warnings warnings={item.warnings} />
                  </td>
                  <td>
                    <span
                      className="dash-badge"
                      data-status={item.published ? 'published' : 'draft'}
                    >
                      {item.published ? '公開' : '下書き'}
                    </span>
                    {!ready && (
                      <div className="dash-small dash-muted">
                        {ITEM_STATUS[item.status] ?? item.status}
                      </div>
                    )}
                  </td>
                  <td className="dash-small">
                    {item.publishedAt ? formatDateTime(item.publishedAt) : '—'}
                  </td>
                  <td className="dash-small">{item.topics.join(', ') || '—'}</td>
                  <td className="dash-small">{item.imageCount}</td>
                  <td>
                    <input
                      aria-label={`${item.title} のスラッグ`}
                      value={choice?.slug ?? ''}
                      disabled={!ready}
                      onChange={(e) => set(item.index, { slug: e.target.value })}
                      size={18}
                    />
                    {conflict !== 'none' && (
                      <div className="dash-small dash-error">
                        {CONFLICT_LABELS[conflict] ?? conflict}。既定ではスキップします
                        (上書きはしません)。 別のスラッグで取り込むときは選択してください。
                      </div>
                    )}
                  </td>
                  <td>
                    {item.published && item.originalUrl ? (
                      <select
                        aria-label={`${item.title} の canonical`}
                        value={choice?.canonical ?? 'zenn'}
                        disabled={!ready}
                        onChange={(e) =>
                          set(item.index, { canonical: e.target.value as Canonical })
                        }
                      >
                        <option value="zenn">Zenn の元記事</option>
                        <option value="self">このブログ</option>
                      </select>
                    ) : (
                      <span className="dash-small dash-muted">このブログ</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <fieldset className="dash-form">
        <legend>Zenn で公開済みの記事</legend>
        <label className="dash-check">
          <input
            type="radio"
            name="publishedAs"
            checked={publishedAs === 'review'}
            onChange={() => setPublishedAs('review')}
          />
          承認待ちで作る (このあと承認すると公開されます)
        </label>
        <label className="dash-check">
          <input
            type="radio"
            name="publishedAs"
            checked={publishedAs === 'draft'}
            onChange={() => setPublishedAs('draft')}
          />
          下書きで作る
        </label>
        <span className="dash-small dash-muted">
          Zenn で下書きの記事は、いつも下書きで作ります。
        </span>
      </fieldset>
      <div className="dash-row">
        <button
          type="button"
          className="dash-primary"
          disabled={busy || selected.length === 0 || job.status !== 'preview'}
          onClick={() => void run()}
        >
          {selected.length} 件を取り込む
        </button>
      </div>
      <ErrorText error={error} />
    </section>
  );
}

function ResultPanel({
  job,
  canApprove,
  approveBatch,
  onChange,
}: {
  job: JobJson;
  canApprove: boolean;
  approveBatch: number;
  onChange: (job: JobJson) => void;
}) {
  const waiting = job.items.filter((i) => i.postId && i.postStatus === 'awaiting_approval');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [deliver, setDeliver] = useState(false);
  const [listInFeed, setListInFeed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<string[]>([]);

  const approve = async () => {
    const ids = waiting.filter((i) => picked.has(i.postId!)).map((i) => i.postId!);
    if (ids.length === 0) return;
    const what = deliver
      ? 'ほかのサーバーと RSS にも (猶予時間のあとで) 配信します。'
      : listInFeed
        ? 'ほかのサーバーには配信せず、RSS には載せます。'
        : 'ほかのサーバーと RSS には配信しません (サイトには公開されます)。';
    if (!window.confirm(`${ids.length} 件を承認して公開します。${what}よろしいですか?`)) return;
    setError(null);
    setFailures([]);
    const failed: string[] = [];
    let latest = job;
    try {
      for (let i = 0; i < ids.length; i += approveBatch) {
        setBusy(`承認中 ${Math.min(i + approveBatch, ids.length)}/${ids.length}`);
        const res = await api<{
          results: Array<{ postId: string; ok: boolean; reason?: string }>;
          job: JobJson;
        }>(`${API}/jobs/${job.id}/approve`, {
          method: 'POST',
          json: { postIds: ids.slice(i, i + approveBatch), deliver, listInFeed },
        });
        latest = res.job;
        for (const r of res.results) {
          if (!r.ok) {
            const title = job.items.find((it) => it.postId === r.postId)?.title ?? r.postId;
            failed.push(`${title}: ${r.reason ?? '失敗'}`);
          }
        }
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      setFailures(failed);
      setPicked(new Set());
      onChange(latest);
    }
  };

  const imported = job.items.filter((i) => i.postId);
  const failedItems = job.items.filter((i) => i.status === 'failed' && i.kind === 'article');
  return (
    <section className="dash-panel dash-form">
      <h2>
        {job.status === 'running'
          ? `取り込み中 (${job.processed}/${job.total})`
          : `取り込み結果: ${job.source.label}`}
      </h2>
      {job.status === 'running' && (
        <progress max={job.total || 1} value={job.processed} aria-label="取り込みの進み具合" />
      )}
      <Warnings warnings={job.warnings} />
      <ul className="dash-list">
        {imported.map((item) => (
          <li key={item.index}>
            <div>
              {canApprove && item.postStatus === 'awaiting_approval' && (
                <input
                  type="checkbox"
                  aria-label={`${item.title} を承認する`}
                  checked={picked.has(item.postId!)}
                  onChange={(e) =>
                    setPicked((p) => {
                      const next = new Set(p);
                      if (e.target.checked) next.add(item.postId!);
                      else next.delete(item.postId!);
                      return next;
                    })
                  }
                />
              )}{' '}
              <Link to={`/dashboard/posts/${item.postId}`} className="dash-title-link">
                {item.emoji ? `${item.emoji} ` : ''}
                {item.title}
              </Link>
              <span className="dash-small dash-muted">
                {' '}
                /{item.targetSlug}
                {item.published && item.publishedAt
                  ? ` ・ 元の公開日 ${formatDateTime(item.publishedAt)} (承認後の表示日)`
                  : ''}
              </span>
              <Warnings warnings={item.warnings.filter((w) => w.code.startsWith('image'))} />
            </div>
            <span className="dash-badge" data-status={item.postStatus ?? 'draft'}>
              {POST_STATUS[item.postStatus ?? ''] ?? item.postStatus}
            </span>
          </li>
        ))}
        {failedItems.map((item) => (
          <li key={item.index}>
            <div>
              {item.title}
              <p className="dash-error dash-small">{item.error ?? '取り込めませんでした'}</p>
            </div>
            <span className="dash-badge" data-state="rejected">
              失敗
            </span>
          </li>
        ))}
      </ul>
      {canApprove && waiting.length > 0 && job.status === 'done' && (
        <div className="dash-form">
          <h3>まとめて承認</h3>
          <div className="dash-row dash-small">
            <button type="button" onClick={() => setPicked(new Set(waiting.map((i) => i.postId!)))}>
              承認待ちをすべて選択 ({waiting.length})
            </button>
          </div>
          <label className="dash-check">
            <input
              type="checkbox"
              checked={deliver}
              onChange={(e) => setDeliver(e.target.checked)}
            />
            配信する (ほかのサーバーと RSS に、猶予時間のあとで届けます)
          </label>
          <label className="dash-check">
            <input
              type="checkbox"
              checked={listInFeed || deliver}
              disabled={deliver}
              onChange={(e) => setListInFeed(e.target.checked)}
            />
            RSS には載せる (ほかのサーバーには配信しません)
          </label>
          <p className="dash-small dash-muted">
            既定では配信しません。Zenn
            で公開済みの記事をフォロワーに新着として届けないためです。あとから記事一覧の「配信する」で配信できます。
          </p>
          <div className="dash-row">
            <button
              type="button"
              className="dash-primary"
              disabled={picked.size === 0 || busy !== null}
              onClick={() => void approve()}
            >
              {busy ?? `${picked.size} 件を承認して公開`}
            </button>
          </div>
        </div>
      )}
      {failures.length > 0 && (
        <ul className="dash-error dash-small">
          {failures.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <ErrorText error={error} />
    </section>
  );
}

export function ZennImportPanel({ blogId }: { blogId: string }) {
  const mine = useResource('my-blogs', () => api<{ blogs: MyBlogJson[] }>('/api/blogs'));
  const config = useResource(`zenn-import-config`, () => api<ConfigJson>(`${API}/config`));
  const history = useResource(`zenn-import-jobs:${blogId}`, () =>
    api<{ jobs: JobSummaryJson[] }>(`${API}/jobs?blogId=${encodeURIComponent(blogId)}`),
  );
  const [job, setJob] = useState<JobJson | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(async (id: string) => {
    setError(null);
    try {
      setJob(await api<JobJson>(`${API}/jobs/${id}`));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  // Reopen the latest import (a preview or a run in progress is picked up again).
  useEffect(() => {
    const latest = history.data?.jobs[0];
    if (job || !latest) return;
    let live = true;
    api<JobJson>(`${API}/jobs/${latest.id}`).then(
      (next) => live && setJob(next),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [history.data, job]);

  // Progress: poll while the server works in the background.
  const working = job?.status === 'fetching' || job?.status === 'running';
  const jobId = job?.id;
  const reloadHistory = history.reload;
  useEffect(() => {
    if (!working || !jobId) return;
    const id = setInterval(() => {
      void api<JobJson>(`${API}/jobs/${jobId}`).then(
        (next) => {
          setJob(next);
          if (next.status !== 'fetching' && next.status !== 'running') void reloadHistory();
        },
        (e: unknown) => setError(errorMessage(e)),
      );
    }, 2000);
    return () => clearInterval(id);
  }, [working, jobId, reloadHistory]);

  const entry = mine.data?.blogs.find((b) => b.blog.id === blogId);
  if (config.error) {
    return (
      <p className="dash-error">
        Zenn の取り込みは使えません ({config.error}
        )。管理者がプラグインを無効にしている可能性があります。
      </p>
    );
  }
  if (mine.data && !entry) return <p className="dash-error">このブログにはアクセスできません。</p>;
  if (!entry || !config.data) return <p className="dash-muted">読み込み中…</p>;

  const discard = async () => {
    if (!job) return;
    setError(null);
    try {
      await api(`${API}/jobs/${job.id}`, { method: 'DELETE' });
      setJob(null);
      await history.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const update = (next: JobJson) => {
    setJob(next);
    void history.reload();
  };

  const showSource = !job || job.status === 'done' || job.status === 'failed';
  return (
    <>
      <div className="dash-form" style={{ gap: '0.25rem' }}>
        <h1>Zenn から取り込む</h1>
        <span className="dash-muted dash-small">
          <Link to={`/dashboard/blogs/${blogId}`}>{entry.blog.title}</Link> ・ @{entry.actor.handle}
        </span>
      </div>
      <ErrorText error={error} />
      {job && (job.status === 'preview' || job.status === 'fetching') && (
        <PreviewTable key={job.id} job={job} onChange={update} onDiscard={() => void discard()} />
      )}
      {job && (job.status === 'running' || job.status === 'done') && (
        <ResultPanel
          key={job.id}
          job={job}
          canApprove={APPROVER_ROLES.has(entry.role)}
          approveBatch={config.data.approveBatch}
          onChange={update}
        />
      )}
      {job?.status === 'failed' && (
        <p className="dash-error">取り込みに失敗しました: {job.error}</p>
      )}
      {showSource && (
        <SourceForm
          blogId={blogId}
          config={config.data}
          onPreview={(next) => {
            update(next);
          }}
        />
      )}
      {history.data && history.data.jobs.length > 1 && (
        <section className="dash-panel dash-form">
          <h2>これまでの取り込み</h2>
          <ul className="dash-list dash-small">
            {history.data.jobs.map((j) => (
              <li key={j.id}>
                <button type="button" onClick={() => void open(j.id)}>
                  {j.source.label}
                </button>
                <span className="dash-muted">
                  {JOB_STATUS[j.status]} ・ {j.processed}/{j.total} ・ {formatDateTime(j.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
