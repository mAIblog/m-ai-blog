import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { passkey } from '@better-auth/passkey';
import {
  changeEmailConfirmationEmail,
  EmailRateLimitError,
  resetPasswordEmail,
  verifyEmailEmail,
  type EmailContent,
  type EmailPort,
  type Services,
} from '@m-ai-blog/core';
import { createDb, schema } from '@m-ai-blog/db';
import { mailerFor } from './email.ts';
import type { ServerEnv } from './env.ts';
import { readBootstrapToken, readInviteToken } from './registration.ts';
import { buildServices } from './services.ts';

const RESET_PASSWORD_TTL_SECONDS = 60 * 60;
const VERIFY_EMAIL_TTL_SECONDS = 24 * 60 * 60;

/** Auth endpoints where the user waits for an email and should hear that it was not sent. */
const INTERACTIVE_EMAIL_PATHS = /\/(send-verification-email|change-email|verify-email)$/;

export interface AuthDeps {
  /** Drizzle database (defaults to env.DB through D1). Tests pass an in-memory SQLite. */
  db?: Parameters<typeof drizzleAdapter>[0];
  /** Defaults to buildServices(env). */
  services?: () => Services;
  /** Defaults to mailerFor(env). */
  mailer?: EmailPort;
}

/** Origin and host of BETTER_AUTH_URL (the passkey relying party), localhost when unset. */
export function authOrigin(env: Pick<ServerEnv, 'BETTER_AUTH_URL'>): {
  origin: string;
  host: string;
} {
  try {
    const url = new URL(env.BETTER_AUTH_URL ?? 'http://localhost:3000');
    return { origin: url.origin, host: url.hostname };
  } catch {
    return { origin: 'http://localhost:3000', host: 'localhost' };
  }
}

const LAST_LOGIN_METHOD = new APIError('BAD_REQUEST', {
  message: 'This is the last way to sign in to the account. Add another one first.',
  code: 'LAST_LOGIN_METHOD',
});

/**
 * Refuses to remove the last way to sign in: unlinking an account row (password / GitHub) or
 * deleting a passkey must leave at least one of the two. Better Auth's own unlink check only
 * counts account rows; this also covers passkeys.
 */
const lastLoginMethodGuard = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== '/unlink-account' && ctx.path !== '/passkey/delete-passkey') return;
  const session = await getSessionFromCtx(ctx);
  if (!session) return; // the endpoint itself answers 401
  const userId = session.user.id;
  const [accounts, passkeys] = await Promise.all([
    ctx.context.internalAdapter.findAccounts(userId),
    ctx.context.adapter.findMany<{ id: string }>({
      model: 'passkey',
      where: [{ field: 'userId', value: userId }],
    }),
  ]);
  const body = (ctx.body ?? {}) as { accountId?: unknown; id?: unknown };
  const removing =
    ctx.path === '/unlink-account'
      ? accounts.some((a) => a.id === body.accountId)
      : passkeys.some((p) => p.id === body.id);
  // Unknown ids fall through to the endpoint (not found / not yours).
  if (removing && accounts.length + passkeys.length <= 1) throw LAST_LOGIN_METHOD;
});

export const createAuth = (env: ServerEnv, deps: AuthDeps = {}) => {
  const github =
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
      : undefined;

  const db = deps.db ?? createDb(env.DB);
  let services: Services | null = null;
  const svc = (): Services => (services ??= deps.services?.() ?? buildServices(env));
  const mailer = deps.mailer ?? mailerFor(env);
  const { origin, host } = authOrigin(env);

  /**
   * Sends one auth email. Over the per-recipient rate limit, interactive endpoints answer 429;
   * elsewhere (sign-up, password reset) the message is dropped so the response does not reveal
   * whether the address has an account, and so a sign-up never fails after the user exists.
   */
  const deliver = async (to: string, content: EmailContent, request?: Request) => {
    try {
      await mailer.send({ to, ...content });
    } catch (error) {
      const interactive =
        request !== undefined && INTERACTIVE_EMAIL_PATHS.test(new URL(request.url).pathname);
      if (error instanceof EmailRateLimitError) {
        if (interactive) {
          throw new APIError('TOO_MANY_REQUESTS', {
            message:
              error.scope === 'minute'
                ? 'An email was sent to this address less than a minute ago.'
                : 'Too many emails were sent to this address today.',
            code: 'EMAIL_RATE_LIMITED',
          });
        }
        console.warn(`auth email to a rate-limited address dropped (${error.scope})`);
        return;
      }
      console.error('auth email failed', error);
      if (interactive) {
        throw new APIError('INTERNAL_SERVER_ERROR', {
          message: 'The email could not be sent.',
          code: 'EMAIL_SEND_FAILED',
        });
      }
    }
  };

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
        passkey: schema.passkeys,
      },
    }),
    emailAndPassword: {
      enabled: true,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }, request) =>
        deliver(
          user.email,
          resetPasswordEmail({
            name: user.name,
            url,
            origin,
            expiresInMinutes: RESET_PASSWORD_TTL_SECONDS / 60,
          }),
          request,
        ),
    },
    // Verification is not required to sign in; unverified accounts cannot approve posts or
    // issue invites while the instance sends email (ServiceConfig.requireVerifiedEmail).
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: VERIFY_EMAIL_TTL_SECONDS,
      sendVerificationEmail: async ({ user, url }, request) =>
        deliver(user.email, verifyEmailEmail({ name: user.name, url, origin }), request),
    },
    socialProviders: github ? { github } : {},
    account: {
      accountLinking: {
        enabled: true,
        // Never unlink the last account row (password or GitHub); see also lastLoginMethodGuard.
        allowUnlinkingAll: false,
        // Implicit linking on GitHub sign-in (same address) stays on Better Auth's defaults: it
        // needs GitHub's verified email and a verified local address (requireLocalEmailVerified),
        // and a GitHub identity already linked to another user is never moved.
        // Linking from the account settings while signed in: the GitHub address may differ.
        allowDifferentEmails: true,
      },
    },
    hooks: { before: lastLoginMethodGuard },
    plugins: [
      passkey({
        rpID: host,
        rpName: 'mAIblog',
        origin,
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Every sign-up path (email and OAuth) goes through the registration mode and invites.
          before: async (user, context) => {
            const request = context?.request ?? null;
            const source = {
              headers: context?.headers ?? request?.headers ?? null,
              url: request?.url ?? null,
            };
            const decision = await svc().registration.admit({
              email: user.email,
              inviteToken: readInviteToken(source),
              bootstrapToken: readBootstrapToken(source),
            });
            if (!decision.allow) {
              throw new APIError('FORBIDDEN', {
                message:
                  decision.reason === 'bootstrap_required'
                    ? 'No administrator has been created yet. The first account needs the bootstrap token.'
                    : decision.reason === 'invite_invalid'
                      ? 'The invitation is invalid, expired or already used.'
                      : decision.reason === 'invite_required'
                        ? 'Registration on this instance requires an invitation.'
                        : 'Registration is closed on this instance.',
                code: decision.reason.toUpperCase(),
              });
            }
            return {
              data: {
                ...user,
                role: decision.role,
                status: decision.status,
                inviteId: decision.inviteId ?? null,
              },
            };
          },
          after: async (user) => {
            try {
              await svc().registration.onUserCreated({
                id: user.id,
                email: user.email,
                name: user.name,
                inviteId: typeof user.inviteId === 'string' ? user.inviteId : null,
                status: (user.status as 'active' | 'pending' | 'suspended' | undefined) ?? 'active',
              });
            } catch (error) {
              console.error('post sign-up processing failed', error);
            }
          },
        },
      },
      session: {
        create: {
          // Suspended accounts cannot sign in. Pending ones can, but see nothing but their status.
          before: async (session) => {
            const user = await svc().context.repo.getUser(session.userId);
            if (user?.status === 'suspended') {
              throw new APIError('FORBIDDEN', {
                message: 'This account is suspended.',
                code: 'ACCOUNT_SUSPENDED',
              });
            }
          },
        },
      },
    },
    user: {
      changeEmail: {
        enabled: true,
        // A verified account confirms from the current address first; Better Auth then sends
        // the verification to the new one (sendVerificationEmail).
        sendChangeEmailConfirmation: async ({ user, newEmail, url }, request) =>
          deliver(
            user.email,
            changeEmailConfirmationEmail({ name: user.name, newEmail, url, origin }),
            request,
          ),
      },
      additionalFields: {
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
        status: { type: 'string', required: false, defaultValue: 'active', input: false },
        inviteId: { type: 'string', required: false, input: false },
      },
    },
  });
};

export type Auth = ReturnType<typeof createAuth>;
export type AuthSession = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>;

// env bindings are stable within an isolate, so reuse the instance per env object.
const cache = new WeakMap<object, Auth>();

export const getAuth = (env: ServerEnv): Auth => {
  let auth = cache.get(env);
  if (!auth) {
    auth = createAuth(env);
    cache.set(env, auth);
  }
  return auth;
};

export const isGithubEnabled = (env: ServerEnv): boolean =>
  Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
