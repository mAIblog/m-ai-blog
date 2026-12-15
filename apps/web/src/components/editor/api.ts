export interface ApiErrorBody {
  error?: string;
  message?: string;
  details?: Record<string, unknown>;
  issues?: Array<{ path: string; message: string }>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;

  constructor(status: number, body: ApiErrorBody) {
    super(body.message ?? body.issues?.[0]?.message ?? body.error ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }

  get reason(): string | undefined {
    const reason = this.body.details?.reason;
    return typeof reason === 'string' ? reason : undefined;
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

export const LOGIN_PATH = '/login';

function redirectToLogin(): void {
  if (typeof window !== 'undefined' && window.location.pathname !== LOGIN_PATH) {
    window.location.assign(LOGIN_PATH);
  }
}

/** JSON fetch against packages/server. 401 sends the browser to the login page. */
export async function api<T>(
  path: string,
  init: Omit<RequestInit, 'body'> & { json?: unknown; body?: BodyInit } = {},
): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  let body = rest.body;
  if (json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(json);
  }
  const res = await fetch(path, { ...rest, headers, body, credentials: 'same-origin' });
  if (res.status === 401) redirectToLogin();
  if (!res.ok) {
    const errorBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new ApiError(res.status, errorBody);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const EMAIL_UNVERIFIED_TEXT =
  'メールアドレスの確認が済んでいないため、この操作はできません。アカウント設定 (/account) から確認メールを送ってください。';

export const errorMessage = (error: unknown): string =>
  isApiError(error)
    ? error.reason === 'email_unverified'
      ? EMAIL_UNVERIFIED_TEXT
      : error.message
    : error instanceof Error
      ? error.message
      : String(error);
