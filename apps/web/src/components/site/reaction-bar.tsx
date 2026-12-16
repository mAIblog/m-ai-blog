'use client';

import { useState } from 'react';
import type { ReactionSummary } from '@m-ai-blog/core';
import { followCall } from './follow-api.ts';

/** Names read out with each emoji button (screen readers, tooltips). */
const LABELS: Record<string, string> = {
  '👍': 'いいね',
  '❤️': 'ハート',
  '🎉': 'おめでとう',
  '😄': '笑顔',
  '🤔': '考え中',
};

interface Props {
  postId: string;
  initial: ReactionSummary;
  signedIn: boolean;
  /** Where to send signed-out visitors back to after login. */
  returnTo: string;
}

/**
 * Emoji reactions under an article (design §7.7): counts per emoji for everyone, toggles for
 * signed-in users. Who reacted is never shown.
 */
export function ReactionBar({ postId, initial, signedIn, returnTo }: Props) {
  const [summary, setSummary] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (emoji: string, reacted: boolean) => {
    setBusy(emoji);
    setError(null);
    try {
      setSummary(
        await followCall<ReactionSummary>(`/api/reactions/posts/${encodeURIComponent(postId)}`, {
          method: 'PUT',
          body: JSON.stringify({ emoji, reacted: !reacted }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="reactions">
      <div className="reaction-list" role="group" aria-label="リアクション">
        {summary.reactions.map((r) => {
          const label = `${LABELS[r.emoji] ?? r.emoji} ${r.count} 件`;
          return signedIn ? (
            <button
              key={r.emoji}
              type="button"
              className="reaction"
              aria-pressed={r.reacted}
              aria-label={r.reacted ? `${label} (リアクション済み)` : label}
              title={LABELS[r.emoji]}
              disabled={busy !== null}
              onClick={() => void toggle(r.emoji, r.reacted)}
            >
              <span aria-hidden="true">{r.emoji}</span>
              <span className="reaction-count" aria-hidden="true">
                {r.count}
              </span>
            </button>
          ) : (
            <span
              key={r.emoji}
              className="reaction"
              role="img"
              aria-label={label}
              title={LABELS[r.emoji]}
            >
              <span aria-hidden="true">{r.emoji}</span>
              <span className="reaction-count" aria-hidden="true">
                {r.count}
              </span>
            </span>
          );
        })}
        {summary.other > 0 && (
          <span
            className="reaction reaction-other"
            title="ほかのサーバーからの、上にない絵文字のリアクション"
          >
            その他 {summary.other}
          </span>
        )}
      </div>
      {!signedIn && (
        <a className="small" href={`/login?next=${encodeURIComponent(returnTo)}`}>
          ログインしてリアクションする
        </a>
      )}
      {error && (
        <span className="error small" role="status">
          {error}
        </span>
      )}
    </div>
  );
}
