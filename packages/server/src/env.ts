import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import type { JobMessage } from '@m-ai-blog/core';

export interface ServerEnv {
  DB: D1Database;
  MEDIA: R2Bucket;
  JOBS: Queue<JobMessage>;
  KV: KVNamespace;
  /** Grants, tokens and DCR clients of workers-oauth-provider (agents / MCP). */
  OAUTH_KV: KVNamespace;
  /** Injected by workers-oauth-provider for requests it routes. */
  OAUTH_PROVIDER?: OAuthHelpers;
  /** HMAC key for /preview/:token links; falls back to BETTER_AUTH_SECRET. */
  PREVIEW_SECRET?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 'immediate' publishes right after approval (local dev); default uses the JOBS queue. */
  PUBLISH_MODE?: string;
  /** Delivery / inbox queue of the ActivityPub plugin (Fedify). Optional: without it activities are sent inline. */
  FEDERATION_QUEUE?: Queue;
  /** 'true' lets federation talk to private addresses over http (local development only). */
  FEDERATION_ALLOW_PRIVATE_ADDRESS?: string;
}
