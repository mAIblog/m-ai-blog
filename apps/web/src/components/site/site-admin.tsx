'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import type {
  InstanceRevisionDisplaySettings,
  LegalKind,
  LegalSettings,
  PublicSite,
  RevisionDisplayLevel,
  SiteImageKind,
  ThemeSummary,
} from '@m-ai-blog/core';

const LEVELS: { value: RevisionDisplayLevel; label: string }[] = [
  { value: 'off', label: '表示しない(公開日のみ)' },
  { value: 'updated', label: '最終更新日' },
  { value: 'history', label: '更新履歴' },
  { value: 'diff', label: '更新履歴 + 差分' },
];

const rank = (level: RevisionDisplayLevel) => LEVELS.findIndex((l) => l.value === level);

const IMAGES: {
  kind: SiteImageKind;
  label: string;
  fallback: string;
  accept: string;
  hint: string;
}[] = [
  {
    kind: 'logo',
    label: 'ロゴ',
    fallback: '/brand/mAIblog-logo.svg',
    accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif',
    hint: 'ヘッダーに表示します。横長の PNG / WebP を推奨(2MB まで)。',
  },
  {
    kind: 'logo_dark',
    label: 'ダークモード用のロゴ',
    fallback: '/brand/mAIblog-logo-inverse.svg',
    accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif',
    hint: '任意。ダークモードのとき、ロゴの代わりに表示します。上のロゴを設定しているときだけ使い、未設定ならダークモードでも上のロゴを表示します(2MB まで)。',
  },
  {
    kind: 'favicon',
    label: 'ファビコン',
    fallback: '/brand/favicon-32.png',
    accept: 'image/png,image/x-icon,image/vnd.microsoft.icon,image/webp',
    hint: 'ICO または 正方形の PNG。',
  },
  {
    kind: 'ogp',
    label: 'OGP 画像',
    fallback: '/brand/ogp.png',
    accept: 'image/png,image/jpeg,image/webp',
    hint: 'SNS でのシェア用。1200×630 を推奨。',
  },
];

type Status = { kind: 'ok' | 'error'; text: string } | null;

async function call<T>(input: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(input, { ...init, headers, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      error?: string;
      details?: { issues?: { path: string; message: string }[] };
      issues?: { path: string; message: string }[];
    } | null;
    const issues = body?.details?.issues ?? body?.issues;
    const detail = issues?.map((i) => `${i.path}: ${i.message}`).join(', ');
    throw new Error(
      [body?.message ?? body?.error ?? `HTTP ${res.status}`, detail].filter(Boolean).join(' — '),
    );
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

function Panel({
  title,
  children,
  status,
}: {
  title: string;
  children: ReactNode;
  status: Status;
}) {
  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">{title}</h2>
      {children}
      {status && (
        <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
          {status.text}
        </p>
      )}
    </section>
  );
}

/** Per-user daily agent quotas (design §5.1). */
type AgentDailyLimits = Record<'drafts' | 'reviews' | 'publishes' | 'uploads' | 'imports', number>;

const MAX_AGENT_DAILY_LIMIT = 10_000;

const AGENT_LIMIT_FIELDS: ReadonlyArray<readonly [keyof AgentDailyLimits, string]> = [
  ['drafts', '下書きの新規作成'],
  ['reviews', 'レビュー依頼'],
  ['publishes', '承認なしの公開 (配信の前倒しを含む)'],
  ['uploads', '画像のアップロード'],
  ['imports', 'Zenn からの取り込み (記事数)'],
];

const toLimitInputs = (limits: AgentDailyLimits): Record<keyof AgentDailyLimits, string> => ({
  drafts: String(limits.drafts),
  reviews: String(limits.reviews),
  publishes: String(limits.publishes),
  uploads: String(limits.uploads),
  imports: String(limits.imports),
});

/** Same upper bound as the agent policy grace period (7 days). */
const MAX_GRACE_MINUTES = 7 * 24 * 60;

export function SiteAdmin(props: {
  site: PublicSite;
  themes: ThemeSummary[];
  revisionDisplay: InstanceRevisionDisplaySettings;
  publishGraceMinutes: number;
  allowAgentExpedite: boolean;
  agentDailyLimits: AgentDailyLimits;
  legal: LegalSettings;
  legalTemplates: Record<LegalKind, string>;
}) {
  return (
    <div className="admin-grid">
      <GeneralPanel
        site={props.site}
        publishGraceMinutes={props.publishGraceMinutes}
        allowAgentExpedite={props.allowAgentExpedite}
        agentDailyLimits={props.agentDailyLimits}
      />
      <ImagesPanel site={props.site} />
      <ThemesPanel themes={props.themes} />
      <RevisionPanel settings={props.revisionDisplay} />
      <LegalPanel legal={props.legal} templates={props.legalTemplates} />
    </div>
  );
}

function GeneralPanel({
  site,
  publishGraceMinutes,
  allowAgentExpedite,
  agentDailyLimits,
}: {
  site: PublicSite;
  publishGraceMinutes: number;
  allowAgentExpedite: boolean;
  agentDailyLimits: AgentDailyLimits;
}) {
  const [limits, setLimits] = useState(() => toLimitInputs(agentDailyLimits));
  const [name, setName] = useState(site.name);
  const [grace, setGrace] = useState(String(publishGraceMinutes));
  const [expedite, setExpedite] = useState(allowAgentExpedite);
  const [tagline, setTagline] = useState(site.tagline ?? '');
  const [allow, setAllow] = useState(site.allowBlogAppearanceOverride);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await call('/api/site', {
        method: 'PUT',
        body: JSON.stringify({
          name,
          tagline: tagline || null,
          allowBlogAppearanceOverride: allow,
        }),
      });
      const saved = await call<{
        publishGraceMinutes: number;
        allowAgentExpedite: boolean;
        agentDailyLimits: AgentDailyLimits;
      }>('/api/settings/instance', {
        method: 'PUT',
        body: JSON.stringify({
          publishGraceMinutes: Number(grace),
          allowAgentExpedite: expedite,
          agentDailyLimits: Object.fromEntries(
            AGENT_LIMIT_FIELDS.map(([kind]) => [kind, Number(limits[kind])]),
          ),
        }),
      });
      setGrace(String(saved.publishGraceMinutes));
      setExpedite(saved.allowAgentExpedite);
      setLimits(toLimitInputs(saved.agentDailyLimits));
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="基本情報" status={status}>
      <form className="form" onSubmit={save}>
        <label>
          サイト名
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>
        <label>
          キャッチコピー
          <input value={tagline} onChange={(e) => setTagline(e.target.value)} maxLength={200} />
        </label>
        <label className="check">
          <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.target.checked)} />
          ブログごとの見た目の上書き(アクセントカラー・ヘッダー画像・アイコン)を許可する
        </label>
        <label>
          配信までの猶予 (分)
          <input
            type="number"
            min={0}
            max={MAX_GRACE_MINUTES}
            step={1}
            required
            value={grace}
            onChange={(e) => setGrace(e.target.value)}
          />
        </label>
        <p className="muted small">
          承認から、ほかのサーバーと RSS
          に配信するまでの待ち時間。この間は配信を取り消せます。サイトには承認後すぐ公開されます。0
          にすると承認後すぐ配信されます。エージェントによる公開は、ブログごとの猶予とこの値の長いほうが使われます。
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={expedite}
            onChange={(e) => setExpedite(e.target.checked)}
          />
          エージェントによる配信の前倒し (MCP の deliver_now) をブログごとに許可できるようにする
        </label>
        <p className="muted small">
          オフのときは、どのブログでもエージェントは配信を前倒しできません
          (既定はオフ)。オンにしても、各ブログの設定と同意画面の「配信の前倒し」の許可が必要です。
        </p>
        <fieldset className="limits">
          <legend>エージェント (MCP) の 1 日 (24 時間) の上限 (ユーザーごと)</legend>
          {AGENT_LIMIT_FIELDS.map(([kind, label]) => (
            <label key={kind}>
              {label}
              <input
                type="number"
                min={0}
                max={MAX_AGENT_DAILY_LIMIT}
                step={1}
                required
                value={limits[kind]}
                onChange={(e) => setLimits((prev) => ({ ...prev, [kind]: e.target.value }))}
              />
            </label>
          ))}
        </fieldset>
        <p className="muted small">
          AI
          エージェントによる大量投稿を防ぐための上限です。ユーザーのすべてのエージェントの合計を直近
          24 時間で数えます。0
          にするとその操作はエージェントには禁止です。ブログの管理者はブログ設定で
          これより厳しくだけできます。Web 画面で人が行う操作は数えません。ほかに接続ごとの 1
          分あたりの上限 (ツール呼び出し 60 回・書き込み 10 回) があり、こちらはデプロイの設定
          (wrangler の ratelimits) で決まります。
        </p>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            保存
          </button>
        </div>
      </form>
    </Panel>
  );
}

const urlsOf = (site: PublicSite): Record<SiteImageKind, string | null> => ({
  logo: site.logoUrl,
  logo_dark: site.logoDarkUrl,
  favicon: site.faviconUrl,
  ogp: site.ogpUrl,
});

function ImagesPanel({ site }: { site: PublicSite }) {
  const [urls, setUrls] = useState<Record<SiteImageKind, string | null>>(urlsOf(site));
  const [status, setStatus] = useState<Status>(null);

  const apply = (next: PublicSite) => setUrls(urlsOf(next));

  const upload = async (kind: SiteImageKind, file: File | undefined) => {
    if (!file) return;
    const body = new FormData();
    body.set('file', file);
    try {
      apply(await call<PublicSite>(`/api/site/images/${kind}`, { method: 'PUT', body }));
      setStatus({ kind: 'ok', text: 'アップロードしました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  const reset = async (kind: SiteImageKind) => {
    try {
      apply(await call<PublicSite>(`/api/site/images/${kind}`, { method: 'DELETE' }));
      setStatus({ kind: 'ok', text: '既定の画像に戻しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <Panel title="ロゴ・アイコン・OGP" status={status}>
      <ul className="image-slots">
        {IMAGES.map((img) => (
          <li key={img.kind} className="image-slot">
            <div className={`image-preview is-${img.kind}`}>
              <img
                src={
                  urls[img.kind] ?? (img.kind === 'logo_dark' ? urls.logo : null) ?? img.fallback
                }
                alt={`${img.label}のプレビュー`}
              />
            </div>
            <div className="image-slot-body">
              <p className="image-slot-label">
                {img.label}
                {!urls[img.kind] && <span className="badge">既定</span>}
              </p>
              <p className="muted small">{img.hint}</p>
              <div className="actions">
                <label className="button">
                  画像を選ぶ
                  <input
                    type="file"
                    accept={img.accept}
                    hidden
                    onChange={(e) => {
                      void upload(img.kind, e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
                {urls[img.kind] && (
                  <button type="button" className="button" onClick={() => void reset(img.kind)}>
                    既定に戻す
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function ThemesPanel({ themes: initial }: { themes: ThemeSummary[] }) {
  const [themes, setThemes] = useState(initial);
  const [status, setStatus] = useState<Status>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setThemes((await call<{ themes: ThemeSummary[] }>('/api/themes')).themes);
  };

  const importTheme = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setWarnings([]);
    try {
      const body = new FormData();
      body.set('file', file);
      const result = await call<{ theme: ThemeSummary; warnings: string[] }>(
        `/api/themes/import${replace ? '?replace=1' : ''}`,
        { method: 'POST', body },
      );
      setWarnings(result.warnings);
      setStatus({
        kind: 'ok',
        text: `「${result.theme.name}」を取り込みました。プレビューで確認してから適用してください。`,
      });
      setPreview(result.theme.id);
      setFile(null);
      await refresh();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const activate = async (theme: ThemeSummary) => {
    try {
      await call(`/api/themes/${theme.id}/activate`, { method: 'POST' });
      window.location.reload();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  const remove = async (theme: ThemeSummary) => {
    if (!window.confirm(`テーマ「${theme.name}」を削除しますか?`)) return;
    try {
      await call(`/api/themes/${theme.id}`, { method: 'DELETE' });
      if (preview === theme.id) setPreview(null);
      await refresh();
      setStatus({ kind: 'ok', text: '削除しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <Panel title="テーマ" status={status}>
      <ul className="theme-list">
        {themes.map((t) => (
          <li key={t.id} className={t.active ? 'theme-item is-active' : 'theme-item'}>
            <div className="theme-item-head">
              <strong>{t.name}</strong>
              <span className="muted small">
                {t.id} v{t.version}
                {t.author && ` · ${t.author}`}
              </span>
              {t.builtin && <span className="badge">組み込み</span>}
              {t.active && <span className="badge badge-active">適用中</span>}
            </div>
            {t.description && <p className="muted small">{t.description}</p>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setPreview(t.id)}>
                プレビュー
              </button>
              {!t.active && (
                <button type="button" className="button primary" onClick={() => void activate(t)}>
                  適用
                </button>
              )}
              <a className="button" href={`/api/themes/${t.id}/export`} download>
                エクスポート
              </a>
              {!t.builtin && !t.active && (
                <button type="button" className="button danger" onClick={() => void remove(t)}>
                  削除
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <form className="form theme-import" onSubmit={importTheme}>
        <p className="admin-subtitle">テーマをインポート(.zip)</p>
        <p className="muted small">
          theme.json と theme.css、assets/ を含む zip。CSS は安全なものだけを取り込み、外部 URL
          は読み込みません。
        </p>
        <input
          type="file"
          accept=".zip,application/zip"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <label className="check">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          同じ ID のテーマがあれば上書きする
        </label>
        <div className="actions">
          <button type="submit" className="button primary" disabled={!file || busy}>
            インポート
          </button>
        </div>
        {warnings.length > 0 && (
          <details className="warnings" open>
            <summary>取り込み時の注意({warnings.length} 件)</summary>
            <ul>
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </form>

      {preview && (
        <div className="theme-preview">
          <div className="theme-preview-bar">
            <span>プレビュー: {themes.find((t) => t.id === preview)?.name ?? preview}</span>
            <a href={`/?theme-preview=${preview}`} target="_blank" rel="noreferrer">
              新しいタブで開く
            </a>
            <button type="button" className="button" onClick={() => setPreview(null)}>
              閉じる
            </button>
          </div>
          <iframe title="テーマのプレビュー" src={`/?theme-preview=${preview}`} />
        </div>
      )}
    </Panel>
  );
}

function RevisionPanel({ settings }: { settings: InstanceRevisionDisplaySettings }) {
  const [cap, setCap] = useState(settings.cap);
  const [level, setLevel] = useState(settings.default);
  const [showEditor, setShowEditor] = useState(settings.showEditor);
  const [showAi, setShowAi] = useState(settings.showAiInvolvement);
  const [status, setStatus] = useState<Status>(null);

  const changeCap = (next: RevisionDisplayLevel) => {
    setCap(next);
    if (rank(level) > rank(next)) setLevel(next);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call('/api/settings/revision-display', {
        method: 'PUT',
        body: JSON.stringify({ cap, default: level, showEditor, showAiInvolvement: showAi }),
      });
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <Panel title="リビジョン表示" status={status}>
      <form className="form" onSubmit={save}>
        <label>
          上限(ブログ・記事はこれより上を選べません)
          <select value={cap} onChange={(e) => changeCap(e.target.value as RevisionDisplayLevel)}>
            {LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          既定値
          <select value={level} onChange={(e) => setLevel(e.target.value as RevisionDisplayLevel)}>
            {LEVELS.map((l) => (
              <option key={l.value} value={l.value} disabled={rank(l.value) > rank(cap)}>
                {l.label}
                {rank(l.value) > rank(cap) ? '(上限を超えるため選べません)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={showEditor}
            onChange={(e) => setShowEditor(e.target.checked)}
          />
          更新履歴に編集者を表示する
        </label>
        <label className="check">
          <input type="checkbox" checked={showAi} onChange={(e) => setShowAi(e.target.checked)} />
          更新履歴に AI 関与の有無を表示する
        </label>
        <p className="muted small">
          上限を下げると、上限を超えて保存されているブログ・記事の設定は表示時に上限まで切り詰められます。
        </p>
        <div className="actions">
          <button type="submit" className="button primary">
            保存
          </button>
        </div>
      </form>
    </Panel>
  );
}

const LEGAL_DOCS: { kind: LegalKind; label: string; path: string }[] = [
  { kind: 'terms', label: '利用規約', path: '/terms' },
  { kind: 'privacy', label: 'プライバシーポリシー', path: '/privacy' },
];

const LEGAL_MAX_LENGTH = 50_000;

const formatSavedAt = (value: Date | string | null): string =>
  value
    ? new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium' })
    : '';

function LegalPanel({
  legal,
  templates,
}: {
  legal: LegalSettings;
  templates: Record<LegalKind, string>;
}) {
  const [saved, setSaved] = useState(legal);
  const [texts, setTexts] = useState<Record<LegalKind, string>>({
    terms: legal.terms.markdown ?? '',
    privacy: legal.privacy.markdown ?? '',
  });
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const insertTemplate = (kind: LegalKind, label: string) => {
    if (texts[kind].trim() && !window.confirm(`いまの${label}の内容を雛形で置き換えますか?`)) {
      return;
    }
    setTexts((prev) => ({ ...prev, [kind]: templates[kind] }));
    setStatus({
      kind: 'ok',
      text: `${label}の雛形を入れました。運営者の名前と連絡先などを書き換えてから保存してください。`,
    });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const next = await call<LegalSettings>('/api/site/legal', {
        method: 'PUT',
        body: JSON.stringify({ terms: texts.terms || null, privacy: texts.privacy || null }),
      });
      setSaved(next);
      setTexts({ terms: next.terms.markdown ?? '', privacy: next.privacy.markdown ?? '' });
      setStatus({ kind: 'ok', text: '保存しました。' });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="利用規約とプライバシーポリシー" status={status}>
      <form className="form" onSubmit={save}>
        <p className="muted small">
          Markdown で書きます。保存すると /terms と /privacy
          で公開され、フッターと新規登録の画面にリンクが出ます。空にすると非公開になりリンクも消えます。両方を公開すると、新規登録のボタンが「利用規約とプライバシーポリシーに同意して登録」になります。
        </p>
        {LEGAL_DOCS.map((doc) => (
          <div key={doc.kind} className="legal-field">
            <label>
              {doc.label}
              <textarea
                rows={14}
                maxLength={LEGAL_MAX_LENGTH}
                value={texts[doc.kind]}
                onChange={(e) => {
                  const value = e.target.value;
                  setTexts((prev) => ({ ...prev, [doc.kind]: value }));
                }}
              />
            </label>
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={() => insertTemplate(doc.kind, doc.label)}
              >
                雛形を挿入
              </button>
              {saved[doc.kind].markdown ? (
                <>
                  <a className="button" href={doc.path} target="_blank" rel="noopener">
                    公開ページを見る
                  </a>
                  <span className="muted small">
                    公開中 (最終更新 {formatSavedAt(saved[doc.kind].updatedAt)})
                  </span>
                </>
              ) : (
                <span className="muted small">未設定 (公開していません)</span>
              )}
            </div>
          </div>
        ))}
        <p className="muted small">
          雛形は、このサイトが保存する情報
          (メールアドレス、表示名、記事とリビジョン、画像、エージェントの接続と監査ログ、ActivityPub
          でほかのサーバーに送られる情報、Cookie)
          と削除の方法をまとめたものです。運営者の名前と連絡先を入れ、運用に合わせて直してから公開してください。
        </p>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            保存
          </button>
        </div>
      </form>
    </Panel>
  );
}
