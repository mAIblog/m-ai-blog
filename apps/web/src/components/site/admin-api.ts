export type Status = { kind: 'ok' | 'error'; text: string } | null;

/** JSON request against /api for the admin screens; errors carry the server message. */
export async function adminCall<T>(input: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(input, { ...init, headers, credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      error?: string;
      details?: { reason?: unknown };
      issues?: { path: string; message: string }[];
    } | null;
    if (body?.details?.reason === 'email_unverified') {
      throw new Error(
        'メールアドレスの確認が済んでいないため、この操作はできません。アカウント設定 (/account) から確認メールを送ってください。',
      );
    }
    const detail = body?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ');
    throw new Error(
      [body?.message ?? body?.error ?? `HTTP ${res.status}`, detail].filter(Boolean).join(' — '),
    );
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}
