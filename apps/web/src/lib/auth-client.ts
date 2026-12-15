import { passkeyClient } from '@better-auth/passkey/client';
import { createAuthClient } from 'better-auth/react';

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [passkeyClient()] });

/** GET /api/auth-config: which sign-in methods this instance offers. */
export interface AuthConfig {
  emailPassword: boolean;
  github: boolean;
  passkey: boolean;
  /** Whether emails really leave the instance (false: they are only written to the log). */
  emailDelivery: boolean;
}

export const fetchAuthConfig = (): Promise<AuthConfig> =>
  fetch('/api/auth-config').then((res) => res.json() as Promise<AuthConfig>);

/** Japanese text for Better Auth error codes shown on the auth screens. */
export const AUTH_ERRORS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'メールアドレスかパスワードが違います。',
  USER_ALREADY_EXISTS: 'このメールアドレスはすでに登録されています。',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'このメールアドレスはすでに登録されています。',
  INVALID_TOKEN: 'リンクが無効か、期限切れです。もう一度やり直してください。',
  PASSWORD_TOO_SHORT: 'パスワードが短すぎます (8 文字以上)。',
  EMAIL_RATE_LIMITED:
    'このアドレスには少し前にメールを送りました。1 分ほど待ってからやり直してください。',
  EMAIL_SEND_FAILED: 'メールを送れませんでした。しばらくしてからやり直してください。',
  ACCOUNT_SUSPENDED: 'このアカウントは停止されています。',
  FAILED_TO_UNLINK_LAST_ACCOUNT: '最後のログイン方法は外せません。',
  LAST_LOGIN_METHOD: '最後のログイン方法は外せません。先に別の方法を追加してください。',
  SOCIAL_ACCOUNT_ALREADY_LINKED: 'この GitHub アカウントは別のユーザーに連携されています。',
  EMAIL_NOT_VERIFIED:
    'メールアドレスがまだ確認されていません。確認メールを送り直したので、メール内のリンクで確認してからログインしてください (届かない場合は 1 分ほど待ってからもう一度ログインしてください)。',
  EMAIL_NOT_VERIFIED_FOR_LOGIN_METHOD:
    'パスキーの登録と GitHub 連携は、メールアドレスを確認してからできます。',
  DISPLAY_NAME_EMPTY: '表示名を入力してください。',
  DISPLAY_NAME_TOO_LONG: '表示名は 50 文字以内にしてください。',
  DISPLAY_NAME_LINE_BREAK: '表示名に改行は使えません。',
  DISPLAY_NAME_URL: '表示名に URL やドメイン名は使えません。',
};

export const authErrorText = (
  error: { code?: string | undefined; message?: string | undefined } | null | undefined,
  fallback = '失敗しました',
): string => (error?.code && AUTH_ERRORS[error.code]) || error?.message || fallback;
