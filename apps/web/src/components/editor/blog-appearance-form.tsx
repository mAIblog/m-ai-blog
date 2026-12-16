'use client';

import { useState, type FormEvent } from 'react';
import type { BlogAppearanceSettings } from '@m-ai-blog/core';
import { ACCENT_MIN_CONTRAST, accentContrast } from './accent-contrast.ts';
import { api, errorMessage, isApiError } from './api.ts';
import { useResource } from './hooks.ts';
import { ErrorText } from './ui.tsx';

type ImageField = 'iconAssetId' | 'iconDarkAssetId' | 'headerImageAssetId';
type Effective = BlogAppearanceSettings['effective'];

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif';

const IMAGES: {
  field: ImageField;
  label: string;
  hint: string;
  url: (e: Effective) => string | null;
}[] = [
  {
    field: 'iconAssetId',
    label: 'アイコン',
    hint: 'ブログのトップと記事ページのブログ名の横、ほかのサーバー (Mastodon など) でのアカウントのアイコンに使います。正方形を推奨。',
    url: (e) => e.iconUrl,
  },
  {
    field: 'iconDarkAssetId',
    label: 'ダークモード用のアイコン',
    hint: '任意。ダークモードのとき、アイコンの代わりに表示します。上のアイコンを設定しているときだけ使い、未設定ならダークモードでも上のアイコンを表示します。',
    url: (e) => e.iconDarkUrl,
  },
  {
    field: 'headerImageAssetId',
    label: 'ヘッダー画像',
    hint: 'ブログのトップ (4:1) と記事ページの上 (6:1) に、中央を切り抜いて表示します。ほかのサーバーではプロフィールのヘッダーになります。横長の画像を推奨。',
    url: (e) => e.headerImageUrl,
  },
];

const REASONS: Record<string, string> = {
  appearance_override_disabled:
    'このインスタンスでは、ブログごとの見た目の変更が許可されていません。',
  session_required: 'この設定は Web 画面からだけ変更できます。',
};

const messageOf = (e: unknown): string =>
  (isApiError(e) && e.reason && REASONS[e.reason]) || errorMessage(e);

const MODE_LABELS = { light: 'ライト', dark: 'ダーク' } as const;

/**
 * The blog's icon (and an optional dark-mode icon), header image and accent color (design §6.1).
 * Images are uploaded to the blog's assets, then set by id.
 */
export function BlogAppearanceForm({ blogId }: { blogId: string }) {
  const endpoint = `/api/blogs/${blogId}/appearance`;
  const settings = useResource<BlogAppearanceSettings>(`appearance:${blogId}`, () =>
    api<BlogAppearanceSettings>(endpoint),
  );
  const [accent, setAccent] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const data = settings.data;
  if (!data) {
    return settings.error ? <ErrorText error={settings.error} /> : <p className="dash-muted">…</p>;
  }

  const locked = !data.overrideAllowed;
  const accentValue = accent ?? data.accentColor ?? '';
  const contrast = accentValue ? accentContrast(accentValue) : null;

  const save = async (
    key: string,
    patch: Partial<Record<ImageField | 'accentColor', string | null>>,
    done: string,
  ) => {
    setBusy(key);
    setError(null);
    setSaved(null);
    try {
      settings.setData(await api<BlogAppearanceSettings>(endpoint, { method: 'PUT', json: patch }));
      setSaved(done);
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const upload = async (field: ImageField, label: string, file: File | undefined) => {
    if (!file) return;
    setBusy(field);
    setError(null);
    setSaved(null);
    try {
      const form = new FormData();
      form.set('blogId', blogId);
      form.set('file', file);
      const { asset } = await api<{ asset: { id: string } }>('/api/assets', {
        method: 'POST',
        body: form,
      });
      await save(field, { [field]: asset.id }, `${label}を更新しました。`);
    } catch (e) {
      setError(messageOf(e));
      setBusy(null);
    }
  };

  const remove = (field: ImageField, label: string) => {
    if (!window.confirm(`${label}を外しますか?`)) return;
    void save(field, { [field]: null }, `${label}を外しました。`);
  };

  const submitAccent = async (event: FormEvent) => {
    event.preventDefault();
    const value = accentValue.trim() || null;
    if (await save('accent', { accentColor: value }, 'アクセントカラーを保存しました。')) {
      setAccent(null);
    }
  };

  const resetAccent = async () => {
    if (
      await save('accent', { accentColor: null }, 'アクセントカラーをサイトの既定に戻しました。')
    ) {
      setAccent(null);
    }
  };

  return (
    <div className="dash-form">
      {locked && (
        <p className="dash-notice">
          このインスタンスでは、管理者がブログごとの見た目の変更
          (アイコン・ヘッダー画像・アクセントカラー)
          を許可していません。設定済みの内容も、許可されるまで公開ページには表示されません。
        </p>
      )}
      <ul className="appearance-images">
        {IMAGES.map((img) => {
          const url = img.url(data.effective);
          const assigned = data[img.field] !== null;
          const needsIcon = img.field === 'iconDarkAssetId' && data.iconAssetId === null;
          return (
            <li key={img.field} className="appearance-slot">
              <div className={`appearance-preview is-${img.field}`}>
                {url ? (
                  <img src={url} alt={`${img.label}のプレビュー`} />
                ) : (
                  <span className="dash-muted dash-small">{assigned ? '非表示' : '未設定'}</span>
                )}
              </div>
              <div className="dash-form">
                <strong className="appearance-label">{img.label}</strong>
                <span className="dash-muted dash-small">{img.hint}</span>
                {needsIcon && assigned && (
                  <span className="dash-muted dash-small">
                    アイコンが未設定のため、今は使われていません。
                  </span>
                )}
                <div className="dash-row">
                  <label
                    className="dash-button"
                    aria-disabled={locked || busy !== null ? true : undefined}
                  >
                    {assigned ? '画像を変更' : '画像をアップロード'}
                    <input
                      type="file"
                      accept={ACCEPT}
                      hidden
                      disabled={locked || busy !== null}
                      onChange={(e) => {
                        void upload(img.field, img.label, e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {assigned && (
                    <button
                      type="button"
                      className="dash-danger"
                      disabled={locked || busy !== null}
                      onClick={() => remove(img.field, img.label)}
                    >
                      外す
                    </button>
                  )}
                  {busy === img.field && <span className="dash-muted dash-small">保存中…</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="dash-muted dash-small">
        PNG / JPEG / WebP / GIF / AVIF (SVG
        は不可)。アップロードした画像はブログの画像として保存されます。外しても画像そのものは削除されません。
      </p>

      <form className="dash-form" onSubmit={(e) => void submitAccent(e)}>
        <label>
          アクセントカラー
          <span className="dash-row">
            <input
              type="color"
              aria-label="アクセントカラーを選ぶ"
              value={/^#[0-9a-f]{6}$/i.test(accentValue) ? accentValue : '#000000'}
              disabled={locked || busy !== null}
              onChange={(e) => setAccent(e.target.value)}
            />
            <input
              type="text"
              value={accentValue}
              placeholder="サイトの既定 (例: #336699)"
              maxLength={64}
              disabled={locked || busy !== null}
              onChange={(e) => setAccent(e.target.value)}
              style={{ flex: 1, width: 'auto' }}
            />
          </span>
        </label>
        <span className="dash-muted dash-small">
          見出しの線やボタンの色に使います。ライトモードとダークモードで同じ色です。#rrggbb のほか
          rgb() / hsl() / oklch() と色名も使えます。
        </span>
        {contrast && (
          <span className={contrast.low.length > 0 ? 'dash-notice' : 'dash-muted dash-small'}>
            標準テーマの背景とのコントラスト比: ライト {contrast.light.toFixed(1)} : 1 ・ ダーク{' '}
            {contrast.dark.toFixed(1)} : 1
            {contrast.low.length > 0 &&
              ` — ${contrast.low.map((m) => MODE_LABELS[m]).join('・')}モードで ${ACCENT_MIN_CONTRAST} : 1 を下回るため、背景に紛れて見えにくくなります。`}
          </span>
        )}
        <div className="dash-row">
          <button type="submit" className="dash-primary" disabled={locked || busy !== null}>
            保存
          </button>
          {data.accentColor !== null && (
            <button
              type="button"
              disabled={locked || busy !== null}
              onClick={() => void resetAccent()}
            >
              サイトの既定に戻す
            </button>
          )}
        </div>
      </form>
      <ErrorText error={error} />
      {saved && (
        <p className="dash-muted dash-small" role="status">
          {saved}
        </p>
      )}
    </div>
  );
}
