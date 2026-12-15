import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import {
  APIError,
  createAuthMiddleware,
  createEmailVerificationToken,
  getSessionFromCtx,
} from 'better-auth/api';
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
import { createDb, schema, type AnyDatabase } from '@m-ai-blog/db';
import { and, eq, ne } from 'drizzle-orm';
import { mailerFor } from './email.ts';
import type { ServerEnv } from './env.ts';
import {
  displayNameProblem,
  MAX_DISPLAY_NAME_LENGTH,
  readBootstrapToken,
  readInviteToken,
  safeDisplayName,
} from './registration.ts';
import { buildServices } from './services.ts';

const RESET_PASSWORD_TTL_SECONDS = 60 * 60;
const VERIFY_EMAIL_TTL_SECONDS = 24 * 60 * 60;
/** Where a verification link lands: verifying never signs in (see autoSignInAfterVerification). */
export const VERIFIED_CALLBACK = '/login?verified=1';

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
const guardLastLoginMethod = async (ctx: AuthMiddlewareContext) => {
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
};

const EMAIL_NOT_VERIFIED_SIGN_IN = new APIError('FORBIDDEN', {
  message: 'Verify your email address first. A new verification link has been sent.',
  code: 'EMAIL_NOT_VERIFIED',
});

/** Paths that attach a new way to sign in to the signed-in account. */
const ATTACH_LOGIN_METHOD_PATHS = new Set([
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/link-social',
]);

const EMAIL_NOT_VERIFIED = new APIError('FORBIDDEN', {
  message: 'Verify your email address before adding a passkey or linking GitHub.',
  code: 'EMAIL_NOT_VERIFIED_FOR_LOGIN_METHOD',
});

/**
 * Account pre-hijacking: someone who signs up with another person's (unverified) address must
 * not be able to plant a passkey or a GitHub link that survives once the real owner takes the
 * account over by verifying or resetting the password. So, while the instance sends email,
 * unverified accounts cannot add either (see also purgeUnverifiedAccess).
 */
const guardAttachLoginMethod = async (ctx: AuthMiddlewareContext) => {
  if (!ATTACH_LOGIN_METHOD_PATHS.has(ctx.path)) return;
  const session = await getSessionFromCtx(ctx);
  if (session && !session.user.emailVerified) throw EMAIL_NOT_VERIFIED;
};

type AuthMiddlewareContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const DISPLAY_NAME_PATHS = new Set(['/sign-up/email', '/update-user']);

/** Sign-up and profile updates: the display name ends up in pages and notifications. */
const guardDisplayName = async (ctx: AuthMiddlewareContext) => {
  if (!DISPLAY_NAME_PATHS.has(ctx.path)) return;
  const name = (ctx.body as { name?: unknown } | undefined)?.name;
  if (name === undefined && ctx.path === '/update-user') return;
  const problem = displayNameProblem(name);
  if (problem) {
    throw new APIError('BAD_REQUEST', {
      message:
        problem === 'too_long'
          ? `The display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`
          : problem === 'empty'
            ? 'The display name is required.'
            : 'The display name cannot contain line breaks or links.',
      code: `DISPLAY_NAME_${problem.toUpperCase()}`,
    });
  }
};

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
  // Without email nobody can verify, so the verified-address requirements are off.
  const requireVerified = mailer.delivers;

  /**
   * Sends a fresh verification link when an unverified account tries to sign in (Better Auth's
   * sendOnSignIn only works with its all-or-nothing requireEmailVerification). Over the
   * per-recipient rate limit it is dropped quietly: the last link is still valid.
   */
  const sendSignInVerification = async (
    ctx: { context: { secret: string; baseURL: string }; request?: Request | undefined },
    user: { id: string; email: string },
  ) => {
    const token = await createEmailVerificationToken(
      ctx.context.secret,
      user.email,
      undefined,
      VERIFY_EMAIL_TTL_SECONDS,
      { userId: user.id },
    );
    const url = `${ctx.context.baseURL}/verify-email?token=${token}&callbackURL=${encodeURIComponent(VERIFIED_CALLBACK)}`;
    await deliver(user.email, verifyEmailEmail({ url, origin }), ctx.request);
  };

  /**
   * The real owner of an address just proved it (verified it, or reset the password through
   * it) on an account that was not verified: whatever someone else may have attached before
   * goes — passkeys, linked OAuth accounts and every session. The password stays (a reset
   * replaces it; a verification keeps the owner's own sign-up password).
   */
  const purgeUnverifiedAccess = async (userId: string) => {
    const sql = db as unknown as AnyDatabase;
    await sql.delete(schema.passkeys).where(eq(schema.passkeys.userId, userId));
    await sql
      .delete(schema.accounts)
      .where(and(eq(schema.accounts.userId, userId), ne(schema.accounts.providerId, 'credential')));
    await sql.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  };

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
      // While the instance sends email, an unverified account cannot sign in with its password
      // (see session.create.before), so sign-up does not sign in either.
      autoSignIn: !requireVerified,
      onPasswordReset: async ({ user }) => {
        if (user.emailVerified) return;
        await purgeUnverifiedAccess(user.id);
        // The reset link reached the mailbox, which is what verification proves.
        await (db as unknown as AnyDatabase)
          .update(schema.users)
          .set({ emailVerified: true })
          .where(eq(schema.users.id, user.id));
      },
      sendResetPassword: async ({ user, url }, request) =>
        deliver(
          user.email,
          resetPasswordEmail({
            url,
            origin,
            expiresInMinutes: RESET_PASSWORD_TTL_SECONDS / 60,
          }),
          request,
        ),
    },
    // While the instance sends email, password sign-in needs a verified address (instance
    // admins excepted, see session.create.before); unverified accounts also cannot approve
    // posts or issue invites (ServiceConfig.requireVerifiedEmail).
    emailVerification: {
      // Only called for an account that was not verified yet (Better Auth skips verified ones).
      beforeEmailVerification: async (user) => {
        await purgeUnverifiedAccess(user.id);
      },
      sendOnSignUp: true,
      // Opening the link proves the mailbox, not the password: whoever clicks signs in
      // themselves afterwards. (A squatter's account must not hand its session to the owner.)
      autoSignInAfterVerification: false,
      expiresIn: VERIFY_EMAIL_TTL_SECONDS,
      sendVerificationEmail: async ({ user, url }, request) =>
        deliver(user.email, verifyEmailEmail({ url, origin }), request),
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
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await guardDisplayName(ctx);
        if (requireVerified) await guardAttachLoginMethod(ctx);
        await guardLastLoginMethod(ctx);
      }),
    },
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
                // Email sign-ups were checked by guardDisplayName; OAuth names are cleaned.
                name: safeDisplayName(user.name),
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
          before: async (session, ctx) => {
            const user = await svc().context.repo.getUser(session.userId);
            if (user?.status === 'suspended') {
              throw new APIError('FORBIDDEN', {
                message: 'This account is suspended.',
                code: 'ACCOUNT_SUSPENDED',
              });
            }
            // Runs after the password was checked, so it reveals nothing to a wrong password.
            if (requireVerified && ctx?.path === '/sign-in/email') {
              const authUser = await ctx.context.internalAdapter.findUserById(session.userId);
              if (
                authUser &&
                !authUser.emailVerified &&
                (authUser as { role?: unknown }).role !== 'admin'
              ) {
                await sendSignInVerification(ctx, authUser);
                throw EMAIL_NOT_VERIFIED_SIGN_IN;
              }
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
          deliver(user.email, changeEmailConfirmationEmail({ newEmail, url, origin }), request),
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
