import type { Principal, Services } from '@m-ai-blog/core';
import type { AuthSession } from './auth.ts';
import type { ServerEnv } from './env.ts';

export interface AppEnv {
  Bindings: ServerEnv;
  Variables: {
    user: AuthSession['user'] | null;
    session: AuthSession['session'] | null;
    principal: Principal | null;
    services: Services;
  };
}
