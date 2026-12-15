'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { adminCall, type Status } from './admin-api.ts';
import { REPORT_REASON_LABEL } from './moderation.tsx';

type ReportStatus = 'open' | 'resolved' | 'dismissed';
type AdminAction = 'resolve' | 'dismiss' | 'unpublish_post' | 'suspend_user' | 'block_domain';

interface ReportJson {
  id: string;
  targetType: 'post' | 'remote_actor' | 'remote_object';
  targetKey: string;
  targetHost: string | null;
  snapshot: Record<string, unknown> | null;
  reason: keyof typeof REPORT_REASON_LABEL;
  comment: string | null;
  status: ReportStatus;
  resolutionAction: string | null;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  reporter: { id: string; name: string } | null;
  targetUser: { id: string; name: string; status: string } | null;
  resolvedBy: { id: string; name: string } | null;
  postState: 'published' | 'unpublished' | 'deleted' | null;
  domainBlocked: boolean;
}

interface DomainBlockJson {
  id: string;
  domain: string;
  reason: string | null;
  createdAt: string;
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  open: '未対応',
  resolved: '対応済み',
  dismissed: '却下',
};

const TARGET_LABEL: Record<ReportJson['targetType'], string> = {
  post: '記事',
  remote_actor: 'リモートのアカウント',
  remote_object: 'リモートの投稿',
};

const ACTION_LABEL: Record<string, string> = {
  none: '対応のみ',
  unpublish_post: '記事を非公開化',
  suspend_user: 'ユーザーを停止',
  block_domain: 'サーバーをブロック',
};

const POST_STATE_LABEL = {
  published: '公開中',
  unpublished: '非公開',
  deleted: '削除済み',
} as const;

const fmt = (iso: string) => new Date(iso).toLocaleString('ja-JP');
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Only links that are plain http(s) or site-relative are rendered as links. */
function safeHref(value: string | null): string | null {
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function StatusLine({ status }: { status: Status }) {
  return status ? (
    <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
      {status.text}
    </p>
  ) : null;
}

export function ModerationAdmin() {
  const [domains, setDomains] = useState<DomainBlockJson[] | null>(null);
  const [domainStatus, setDomainStatus] = useState<Status>(null);

  const loadDomains = useCallback(
    () =>
      adminCall<{ blocks: DomainBlockJson[] }>('/api/admin/moderation/domain-blocks').then(
        (res) => setDomains(res.blocks),
        (error: unknown) => setDomainStatus({ kind: 'error', text: (error as Error).message }),
      ),
    [],
  );

  useEffect(() => {
    void loadDomains();
  }, [loadDomains]);

  return (
    <div className="admin-grid">
      <ReportPanel onDomainsChanged={loadDomains} />
      <DomainBlockPanel
        domains={domains}
        status={domainStatus}
        setStatus={setDomainStatus}
        reload={loadDomains}
      />
    </div>
  );
}

function ReportPanel({ onDomainsChanged }: { onDomainsChanged: () => Promise<unknown> }) {
  const [filter, setFilter] = useState<ReportStatus>('open');
  const [reports, setReports] = useState<ReportJson[] | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const [status, setStatus] = useState<Status>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const fetchReports = useCallback(
    () =>
      adminCall<{ reports: ReportJson[]; openCount: number }>(
        `/api/admin/moderation/reports?status=${filter}`,
      ),
    [filter],
  );

  const load = () =>
    fetchReports().then(
      (res) => {
        setReports(res.reports);
        setOpenCount(res.openCount);
      },
      (error: unknown) => setStatus({ kind: 'error', text: (error as Error).message }),
    );

  useEffect(() => {
    let current = true;
    fetchReports().then(
      (res) => {
        if (!current) return;
        setReports(res.reports);
        setOpenCount(res.openCount);
      },
      (error: unknown) => {
        if (current) setStatus({ kind: 'error', text: (error as Error).message });
      },
    );
    return () => {
      current = false;
    };
  }, [fetchReports]);

  const act = async (report: ReportJson, action: AdminAction, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    try {
      await adminCall(`/api/admin/moderation/reports/${report.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ action, note: notes[report.id]?.trim() || null }),
      });
      setStatus({
        kind: 'ok',
        text: action === 'dismiss' ? '通報を却下しました。' : '対応済みにしました。',
      });
      if (action === 'block_domain') await onDomainsChanged();
      await load();
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">通報</h2>
      <div className="actions">
        {(['open', 'resolved', 'dismissed'] as const).map((f) => (
          <button
            key={f}
            type="button"
            className={filter === f ? 'button primary' : 'button'}
            onClick={() => setFilter(f)}
          >
            {STATUS_LABEL[f]}
            {f === 'open' && openCount > 0 && ` (${openCount})`}
          </button>
        ))}
      </div>
      {!reports ? (
        <p className="muted">読み込み中…</p>
      ) : reports.length === 0 ? (
        <p className="muted">該当する通報はありません。</p>
      ) : (
        <table className="admin-table">
          <thead>
            <tr>
              <th>対象</th>
              <th>理由</th>
              <th>通報者</th>
              <th>状態</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {reports.map((r) => {
              const snap = r.snapshot ?? {};
              const href = safeHref(str(snap.url));
              const title = str(snap.title) ?? str(snap.name) ?? str(snap.handle) ?? r.targetKey;
              return (
                <tr key={r.id}>
                  <td className="report-snapshot">
                    <span className="badge">{TARGET_LABEL[r.targetType]}</span>{' '}
                    {href ? (
                      <a href={href} rel="noopener noreferrer nofollow" target="_blank">
                        {title}
                      </a>
                    ) : (
                      title
                    )}
                    {str(snap.handle) && str(snap.handle) !== title && (
                      <div className="muted small">{str(snap.handle)}</div>
                    )}
                    {r.targetUser && (
                      <div className="muted small">
                        ユーザー: {r.targetUser.name}
                        {r.targetUser.status === 'suspended' && ' (停止中)'}
                      </div>
                    )}
                    {r.postState && (
                      <div className="muted small">記事: {POST_STATE_LABEL[r.postState]}</div>
                    )}
                    {r.targetHost && (
                      <div className="muted small">
                        サーバー: {r.targetHost}
                        {r.domainBlocked && ' (ブロック中)'}
                      </div>
                    )}
                  </td>
                  <td>
                    {REPORT_REASON_LABEL[r.reason] ?? r.reason}
                    {r.comment && <div className="muted small report-snapshot">{r.comment}</div>}
                  </td>
                  <td className="small">
                    {r.reporter?.name ?? '(退会済み)'}
                    <div className="muted">{fmt(r.createdAt)}</div>
                  </td>
                  <td>
                    <span className="badge">{STATUS_LABEL[r.status]}</span>
                    {r.resolutionAction && r.status !== 'open' && (
                      <div className="muted small">
                        {ACTION_LABEL[r.resolutionAction] ?? r.resolutionAction}
                        {r.resolvedBy && ` ・ ${r.resolvedBy.name}`}
                      </div>
                    )}
                    {r.resolutionNote && (
                      <div className="muted small report-snapshot">{r.resolutionNote}</div>
                    )}
                  </td>
                  <td>
                    {r.status === 'open' && (
                      <div className="form">
                        <input
                          aria-label="対応メモ (任意)"
                          placeholder="対応メモ (任意)"
                          maxLength={1000}
                          value={notes[r.id] ?? ''}
                          onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })}
                        />
                        <div className="actions">
                          {r.postState === 'published' && (
                            <button
                              type="button"
                              className="button danger"
                              onClick={() =>
                                void act(
                                  r,
                                  'unpublish_post',
                                  'この記事を非公開にしますか？ 下書きに戻り、ほかのサーバーに配信済みなら削除を送ります。',
                                )
                              }
                            >
                              記事を非公開にする
                            </button>
                          )}
                          {r.targetUser && r.targetUser.status === 'active' && (
                            <button
                              type="button"
                              className="button danger"
                              onClick={() =>
                                void act(
                                  r,
                                  'suspend_user',
                                  `${r.targetUser!.name} を停止しますか？ ログイン中のセッションも切れます。`,
                                )
                              }
                            >
                              ユーザーを停止
                            </button>
                          )}
                          {r.targetHost && !r.domainBlocked && (
                            <button
                              type="button"
                              className="button danger"
                              onClick={() =>
                                void act(
                                  r,
                                  'block_domain',
                                  `${r.targetHost} をブロックしますか？ このサーバーとは受信も送信もしなくなり、フォロー関係も解除されます。`,
                                )
                              }
                            >
                              サーバーをブロック
                            </button>
                          )}
                          <button
                            type="button"
                            className="button primary"
                            onClick={() => void act(r, 'resolve')}
                          >
                            対応済みにする
                          </button>
                          <button
                            type="button"
                            className="button"
                            onClick={() => void act(r, 'dismiss')}
                          >
                            却下
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <StatusLine status={status} />
    </section>
  );
}

function DomainBlockPanel(props: {
  domains: DomainBlockJson[] | null;
  status: Status;
  setStatus: (status: Status) => void;
  reload: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' ? value.trim() : '';
    };
    const domain = text('domain');
    const reason = text('reason');
    if (!domain) return;
    if (
      !window.confirm(
        `${domain} をブロックしますか？ このサーバー (サブドメインを含む) とは受信も送信もしなくなり、フォロー関係も解除されます。`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await adminCall<{ removedFollows: number; removedFollowers: number }>(
        '/api/admin/moderation/domain-blocks',
        { method: 'POST', body: JSON.stringify({ domain, reason: reason || null }) },
      );
      props.setStatus({
        kind: 'ok',
        text: `ブロックしました。フォロー ${res.removedFollows} 件とフォロワー ${res.removedFollowers} 件を解除しました。`,
      });
      form.reset();
      await props.reload();
    } catch (error) {
      props.setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (block: DomainBlockJson) => {
    if (
      !window.confirm(
        `${block.domain} のブロックを解除しますか？ 解除したフォロー関係は戻りません。`,
      )
    )
      return;
    try {
      await adminCall(`/api/admin/moderation/domain-blocks/${block.id}`, { method: 'DELETE' });
      await props.reload();
    } catch (error) {
      props.setStatus({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <section className="admin-panel">
      <h2 className="admin-panel-title">ブロックするサーバー</h2>
      <p className="muted small">
        ブロックしたサーバー (サブドメインを含む)
        からのアクティビティは受け取らず、こちらからも配信しません。
        プラグイン設定の「ブロックするホスト」も同じ扱いです。
      </p>
      <form className="form" onSubmit={add}>
        <label>
          ホスト名
          <input name="domain" required maxLength={500} placeholder="example.com" />
        </label>
        <label>
          理由 (任意。管理者だけが見ます)
          <input name="reason" maxLength={500} />
        </label>
        <div className="actions">
          <button type="submit" className="button danger" disabled={busy}>
            ブロック
          </button>
        </div>
      </form>
      {props.domains && props.domains.length > 0 && (
        <table className="admin-table">
          <thead>
            <tr>
              <th>サーバー</th>
              <th>理由</th>
              <th>登録</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {props.domains.map((d) => (
              <tr key={d.id}>
                <td>{d.domain}</td>
                <td className="small report-snapshot">{d.reason ?? ''}</td>
                <td className="small">{fmt(d.createdAt)}</td>
                <td>
                  <button type="button" className="button" onClick={() => void remove(d)}>
                    解除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {props.domains && props.domains.length === 0 && (
        <p className="muted small">ブロックしているサーバーはありません。</p>
      )}
      <StatusLine status={props.status} />
    </section>
  );
}
