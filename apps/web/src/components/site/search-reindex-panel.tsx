'use client';

import { useState } from 'react';
import { adminCall, type Status } from './admin-api.ts';

/**
 * One-time catch-up of site search for posts published before migration 0020 (design §4.3):
 * until then only their titles are searchable. Runs in batches of 100 until none remain.
 */
export function SearchReindexPanel({ initialRemaining }: { initialRemaining: number }) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setStatus(null);
    try {
      let left = remaining;
      let updated = 0;
      // Bounded: each call handles up to 100 revisions.
      for (let i = 0; i < 100 && left > 0; i++) {
        const res = await adminCall<{ updated: number; remaining: number }>(
          '/api/admin/search/reindex',
          { method: 'POST' },
        );
        updated += res.updated;
        left = res.remaining;
        setRemaining(left);
        if (res.updated === 0) break;
      }
      setStatus({ kind: 'ok', text: `${updated} 件の記事を索引しました。` });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">検索の索引</h2>
      <p className="muted small">
        サイト内検索は、公開ページに表示される本文 (公開時に作るテキスト)
        を探します。この機能より前に公開された記事は、索引を作るまでタイトルだけが検索の対象です。
      </p>
      <p className="small">
        {remaining > 0 ? `索引待ちの記事: ${remaining} 件` : 'すべての記事の本文が索引済みです。'}
      </p>
      {remaining > 0 && (
        <div className="actions">
          <button type="button" className="button primary" disabled={busy} onClick={run}>
            {busy ? '索引を作成中…' : '索引を作成'}
          </button>
        </div>
      )}
      {status && (
        <p className={status.kind === 'error' ? 'error small' : 'notice small'} role="status">
          {status.text}
        </p>
      )}
    </section>
  );
}
