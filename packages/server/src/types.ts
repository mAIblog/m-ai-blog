import type { EmailPort, Principal, Services } from '@m-ai-blog/core';
import type { AccountAuth } from './account-auth.ts';
import type { AuthSession } from './auth.ts';
import type { ServerEnv } from './env.ts';

export interface AppEnv {
  Bindings: ServerEnv;
  Variables: {
    user: AuthSession['user'] | null;
    session: AuthSession['session'] | null;
    principal: Principal | null;
    services: Services;
    /** Transactional email (Cloudflare Email Sending or the console), rate limited per recipient. */
    mailer: EmailPort;
    /** Contact form messages (not rate limited per recipient; see contactMailerFor). */
    contactMailer: EmailPort;
    /** Overrides Better Auth for re-authentication before account deletion (tests). */
    accountAuth: AccountAuth | undefined;
  };
}
