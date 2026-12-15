import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { createDb, schema } from '@m-ai-blog/db';
import type { ServerEnv } from './env.ts';
import { readBootstrapToken, readInviteToken } from './registration.ts';
import { buildServices } from './services.ts';
import type { Services } from '@m-ai-blog/core';

const buildAuth = (env: ServerEnv) => {
  const github =
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
      : undefined;

  const db = createDb(env.DB);
  let services: Services | null = null;
  const svc = (): Services => (services ??= buildServices(env));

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
      },
    }),
    emailAndPassword: { enabled: true },
    socialProviders: github ? { github } : {},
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
      additionalFields: {
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
        status: { type: 'string', required: false, defaultValue: 'active', input: false },
        inviteId: { type: 'string', required: false, input: false },
      },
    },
  });
};

export type Auth = ReturnType<typeof buildAuth>;
export type AuthSession = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>;

// env bindings are stable within an isolate, so reuse the instance per env object.
const cache = new WeakMap<object, Auth>();

export const getAuth = (env: ServerEnv): Auth => {
  let auth = cache.get(env);
  if (!auth) {
    auth = buildAuth(env);
    cache.set(env, auth);
  }
  return auth;
};

export const isGithubEnabled = (env: ServerEnv): boolean =>
  Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
