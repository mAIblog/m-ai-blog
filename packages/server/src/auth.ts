import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { createDb, schema } from '@m-ai-blog/db';
import type { ServerEnv } from './env.ts';
import { decideRegistration } from './registration.ts';
import type { RegistrationMode } from '@m-ai-blog/core';

const buildAuth = (env: ServerEnv) => {
  const github =
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
      : undefined;

  const db = createDb(env.DB);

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
          // Enforce the instance registration mode for every sign-up path (email and OAuth).
          before: async (user) => {
            const row = await env.DB.prepare(
              'SELECT (SELECT registration_mode FROM instance_settings WHERE id = 1) AS mode, (SELECT count(*) FROM users) AS n',
            ).first<{ mode: RegistrationMode | null; n: number }>();
            const decision = decideRegistration({
              mode: row?.mode ?? 'invite',
              existingUsers: row?.n ?? 0,
            });
            if (!decision.allow) {
              throw new APIError('FORBIDDEN', {
                message: 'Registration is closed on this instance.',
              });
            }
            return { data: { ...user, role: decision.role } };
          },
        },
      },
    },
    user: {
      additionalFields: {
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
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
