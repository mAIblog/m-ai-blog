'use client';

import { type FormEvent, useId, useState, useSyncExternalStore } from 'react';
import { fediverseShareUrl, normalizeInstance, shareUrl } from '../../lib/share.ts';

/** Where the reader's Misskey / Mastodon server is remembered (this browser only). */
const INSTANCE_KEY = 'mb-share-instance';

// Storage can be off (private browsing, blocked cookies); the form then simply starts empty.
const loadInstance = () => {
  try {
    return localStorage.getItem(INSTANCE_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveInstance = (host: string) => {
  try {
    localStorage.setItem(INSTANCE_KEY, host);
  } catch {
    // Not remembered; sharing still works.
  }
};

// Browser-only facts, read after hydration (the server renders without them).
const subscribeNever = () => () => {};
const serverFalse = () => false;
const readCanShare = () => typeof navigator.share === 'function';

// The page's title follows client-side navigation (the layout's buttons stay mounted), so watch
// <head> for the <title> React swaps in.
const subscribeTitle = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
};
const readTitle = () => document.title;
const serverTitle = () => '';

interface Props {
  /** Absolute URL to share. */
  url: string;
  /** Title to prefill. Without one, the page's own title is used once it is shown. */
  title?: string;
  /** Name of the button group for screen readers. */
  label?: string;
}

/**
 * Share links under an article and on other public pages: X, Bluesky, Misskey / Mastodon,
 * Hatena Bookmark, copying the link, and the device's share sheet where the browser has one.
 * Only links: no service sees the visit until the reader clicks.
 */
export function ShareButtons({ url, title: givenTitle, label = 'このページをシェア' }: Props) {
  const pageTitle = useSyncExternalStore(subscribeTitle, readTitle, serverTitle);
  const canShare = useSyncExternalStore(subscribeNever, readCanShare, serverFalse);
  const title = givenTitle ?? pageTitle;
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [instance, setInstance] = useState('');
  const inputId = useId();

  const page = { url, title };
  const linkProps = { target: '_blank', rel: 'noopener noreferrer', className: 'share-link' };

  const copy = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('コピーできませんでした。アドレスバーの URL をコピーしてください。');
    }
  };

  const nativeShare = async () => {
    try {
      await navigator.share({ url, title: title || undefined });
    } catch {
      // Closing the share sheet rejects too; nothing to report.
    }
  };

  const openFediverse = () => {
    setError(null);
    setInstance(loadInstance());
    setAsking(true);
  };

  const submitFediverse = (event: FormEvent) => {
    event.preventDefault();
    const host = normalizeInstance(instance);
    if (!host) {
      setError('サーバー名を「misskey.io」のような形で入力してください。');
      return;
    }
    saveInstance(host);
    setAsking(false);
    setError(null);
    window.open(fediverseShareUrl(host, page), '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="share">
      <div className="share-list" role="group" aria-label={label}>
        <span className="share-label" aria-hidden="true">
          シェア
        </span>
        <a href={shareUrl('x', page)} {...linkProps}>
          X
        </a>
        <a href={shareUrl('bluesky', page)} {...linkProps}>
          Bluesky
        </a>
        <button
          type="button"
          className="share-link"
          aria-expanded={asking}
          onClick={asking ? () => setAsking(false) : openFediverse}
        >
          Misskey / Mastodon
        </button>
        <a href={shareUrl('hatena', page)} {...linkProps} title="はてなブックマークに追加">
          はてブ
        </a>
        <button type="button" className="share-link" onClick={() => void copy()}>
          {copied ? 'コピーしました' : 'リンクをコピー'}
        </button>
        {canShare && (
          <button type="button" className="share-link" onClick={() => void nativeShare()}>
            その他の共有
          </button>
        )}
      </div>
      {asking && (
        <form className="share-instance" onSubmit={submitFediverse}>
          <label htmlFor={inputId}>使っているサーバー</label>
          <input
            id={inputId}
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="misskey.io"
            value={instance}
            onChange={(e) => setInstance(e.target.value)}
            autoFocus
          />
          <button type="submit" className="button primary">
            開く
          </button>
        </form>
      )}
      {error && (
        <p className="share-error error small" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
