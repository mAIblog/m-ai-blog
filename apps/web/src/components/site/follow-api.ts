const REASONS: Record<string, string> = {
  federation_disabled: 'このインスタンスでは連合 (ActivityPub) が無効です。',
  self_follow: '自分のブログはフォローできません。',
  delivery_failed: '相手のサーバーにフォローを届けられませんでした。時間をおいて試してください。',
  actor_required: 'リモートのブログをフォローするには、先に自分のブログを作成してください。',
  actor_not_found: 'そのアカウントが見つかりませんでした。',
  local_actor: 'このインスタンスのブログです。ハンドルだけで指定してください。',
  origin_required: 'インスタンスの公開 URL が設定されていません。',
  unauthorized: 'ログインしてください。',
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
