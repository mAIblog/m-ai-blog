'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import type { PreviewLinkJson } from './types.ts';
import { ErrorText } from './ui.tsx';

const TTL_OPTIONS = [
  { seconds: 60 * 60, label: '1 時間' },
  { seconds: 24 * 60 * 60, label: '24 時間' },
  { seconds: 7 * 24 * 60 * 60, label: '7 日' },
];

/** Signed, expiring link to the saved head revision; anyone with the URL can view it. */
export function PreviewLinkButton({ postId, disabled }: { postId: string; disabled: boolean }) {
  const [ttl, setTtl] = useState(TTL_OPTIONS[1]?.seconds ?? 86_400);
  const [link, setLink] = useState<PreviewLinkJson | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setError(null);
    try {
      const created = await api<PreviewLinkJson>(`/api/posts/${postId}/preview-link`, {
        method: 'POST',
        json: { ttlSeconds: ttl },
      });
      setLink(created);
      await navigator.clipboard?.writeText(created.url).catch(() => undefined);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="dash-form" style={{ gap: '0.25rem' }}>
      <div className="dash-row">
        <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))} aria-label="有効期限">
          {TTL_OPTIONS.map((o) => (
            <option key={o.seconds} value={o.seconds}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void create()}
          disabled={disabled}
          title={disabled ? '保存してから発行してください' : undefined}
        >
          共有用プレビュー URL を発行
        </button>
      </div>
      {link && (
        <p className="dash-small">
          <a href={link.path} target="_blank" rel="noreferrer">
            {link.url}
          </a>{' '}
          (コピーしました。{new Date(link.expiresAt).toLocaleString('ja-JP')} まで有効。URL
          を知っている人は誰でも見られます)
        </p>
      )}
      <ErrorText error={error} />
    </div>
  );
}
