'use client';

import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { useResource } from './hooks.ts';
import type { PostWithRevisionJson, SuggestionJson } from './types.ts';
import { AuthorKindBadge, ErrorText } from './ui.tsx';

export interface AcceptedSuggestion extends PostWithRevisionJson {
  suggestion: SuggestionJson;
}

const CONTEXT_CHARS = 40;

/** A few characters around the suggestion's range, taken from the current body when it still matches. */
function contextOf(body: string, s: SuggestionJson): { before: string; after: string } | null {
  const original = s.originalText ?? '';
  const at =
    body.slice(s.rangeStart, s.rangeEnd) === original ? s.rangeStart : body.indexOf(original);
  if (at < 0 || original === '') return null;
  return {
    before: body.slice(Math.max(0, at - CONTEXT_CHARS), at),
    after: body.slice(at + original.length, at + original.length + CONTEXT_CHARS),
  };
}

function SuggestionItem({
  suggestion,
  body,
  busy,
  disabledReason,
  onAccept,
  onReject,
}: {
  suggestion: SuggestionJson;
  body: string;
  busy: boolean;
  disabledReason: string | null;
  onAccept: () => void;
  onReject: () => void;
}) {
  const context = contextOf(body, suggestion);
  return (
    <li className="suggestion">
      <div className="dash-row dash-small">
        <AuthorKindBadge kind={suggestion.authorKind} clientId={suggestion.agentClientId} />
        <span className="dash-muted">
          {new Date(suggestion.createdAt).toLocaleString('ja-JP')}
          {context ? '' : ' ・ 本文が変わったため適用できない可能性があります'}
        </span>
      </div>
      {suggestion.comment && <p className="dash-small">{suggestion.comment}</p>}
      <p className="diff-inline suggestion-diff">
        {context && <span className="dash-muted">…{context.before}</span>}
        {suggestion.originalText ? <del>{suggestion.originalText}</del> : null}
        {suggestion.replacement ? <ins>{suggestion.replacement}</ins> : null}
        {context && <span className="dash-muted">{context.after}…</span>}
      </p>
      <div className="dash-row">
        <button
          type="button"
          className="dash-primary"
          disabled={busy || disabledReason !== null}
          title={disabledReason ?? undefined}
          onClick={onAccept}
        >
          採用
        </button>
        <button type="button" disabled={busy} onClick={onReject}>
          却下
        </button>
      </div>
    </li>
  );
}

/**
 * Open suggestions (mostly from agents) for a post. Accepting creates a new revision on the
 * server; the editor reloads it through onAccepted.
 */
export function SuggestionsPanel({
  postId,
  body,
  dirty,
  onAccepted,
}: {
  postId: string;
  body: string;
  dirty: boolean;
  onAccepted: (result: AcceptedSuggestion) => void;
}) {
  const suggestions = useResource(`suggestions:${postId}`, () =>
    api<{ suggestions: SuggestionJson[] }>(`/api/posts/${postId}/suggestions?status=open`),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = suggestions.data?.suggestions ?? [];

  const act = async (id: string, action: 'accept' | 'reject') => {
    setBusy(id);
    setError(null);
    try {
      const result = await api<AcceptedSuggestion | { suggestion: SuggestionJson }>(
        `/api/suggestions/${id}/${action}`,
        { method: 'POST' },
      );
      if (action === 'accept' && 'revision' in result) onAccepted(result);
      await suggestions.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <details className="dash-panel" open={open.length > 0}>
      <summary>
        修正提案 ({open.length})
        <button
          type="button"
          className="dash-small"
          style={{ marginInlineStart: '0.5rem' }}
          onClick={(e) => {
            e.preventDefault();
            void suggestions.reload();
          }}
        >
          再読み込み
        </button>
      </summary>
      <ErrorText error={suggestions.error ?? error} />
      {open.length === 0 ? (
        <p className="dash-muted dash-small">
          未対応の提案はありません。AI エージェントは MCP の suggest_edits で提案を送れます。
        </p>
      ) : (
        <ul className="dash-list">
          {open.map((s) => (
            <SuggestionItem
              key={s.id}
              suggestion={s}
              body={body}
              busy={busy !== null}
              disabledReason={dirty ? '未保存の変更を保存してから採用してください' : null}
              onAccept={() => void act(s.id, 'accept')}
              onReject={() => void act(s.id, 'reject')}
            />
          ))}
        </ul>
      )}
    </details>
  );
}
