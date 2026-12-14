import type { JobMessage } from '@m-ai-blog/core';

export interface ServerEnv {
  DB: D1Database;
  MEDIA: R2Bucket;
  JOBS: Queue<JobMessage>;
  KV: KVNamespace;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 'immediate' publishes right after approval (local dev); default uses the JOBS queue. */
  PUBLISH_MODE?: string;
}
