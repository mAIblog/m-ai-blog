const REASONS: Record<string, string> = {
  federation_disabled: 'このインスタンスでは連合 (ActivityPub) が無効です。',
  self_follow: '自分のブログはフォローできません。',
  delivery_failed: '相手のサーバーにフォローを届けられませんでした。時間をおいて試してください。',
  actor_required: 'リモートのブログをフォローするには、先に自分のブログを作成してください。',
  actor_not_found: 'そのアカウントが見つかりませんでした。',
  local_actor: 'このインスタンスのブログです。ハンドルだけで指定してください。',
  origin_required: 'インスタンスの公開 URL が設定されていません。',
  unauthorized: 'ログインしてください。',
  blocked: 'ブロック中のアカウントまたはサーバーです。先にブロックを解除してください。',
  instance_blocked: 'このサーバーはインスタンスの管理者がブロックしています。',
  local_target: 'このインスタンスのアカウントはここではブロックできません。',
  invalid_block_target:
    '@user@host、アカウントの URL、またはホスト名 (example.com) を入力してください。',
  too_many_blocks: 'ブロックできる数の上限に達しました。不要なブロックを解除してください。',
  report_limit: '短時間に多くの通報が送られました。しばらく時間をおいてから試してください。',
  own_content: '自分の記事は通報できません。',
  comment_required: '「その他」を選んだときは、内容を書いてください。',
  cross_site: 'ほかのサイトからの操作は受け付けません。ページを開き直してください。',
  reactions_disabled: 'このブログはリアクションを受け付けていません。',
  reaction_limit: 'リアクションが多すぎます。しばらく時間をおいてから試してください。',
  reaction_burst_limit: '短時間に多くのリアクションが送られました。少し待ってから試してください。',
  unknown_reaction: 'その絵文字ではリアクションできません。',
  session_required: 'この操作はブラウザでログインしてから行ってください。',
};

/** JSON request for the follow screens; known failure reasons become readable messages. */
export async function followCall<T>(input: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(input, { ...init, headers, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      error?: string;
      details?: { reason?: string };
    } | null;
    const reason = body?.details?.reason;
    throw new Error(
      (reason && REASONS[reason]) ??
        (res.status === 401 ? REASONS.unauthorized : undefined) ??
        body?.message ??
        body?.error ??
        `HTTP ${res.status}`,
    );
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}
