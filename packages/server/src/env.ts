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
  /**
   * Secret that the first sign-up (the instance admin) must present. Required when BETTER_AUTH_URL
   * is not a local origin: without it a public instance refuses every sign-up.
   */
  BOOTSTRAP_TOKEN?: string;
  /** Local development only: lets the first loopback sign-up become admin without BOOTSTRAP_TOKEN. */
  ALLOW_INSECURE_LOCAL_BOOTSTRAP?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Cloudflare Email Sending (wrangler "send_email": [{ "name": "EMAIL" }]). */
  EMAIL?: SendEmail;
  /**
   * Sender of transactional email, e.g. "mAIblog <noreply@maiblog.dev>" (the domain must be
   * onboarded to Email Sending). Without it (or without EMAIL) emails are only logged.
   */
  MAIL_FROM?: string;
  /** 'immediate' also skips the delivery grace period after approval (local dev only). */
  PUBLISH_MODE?: string;
  /** Delivery / inbox queue of the ActivityPub plugin (Fedify). Optional: without it activities are sent inline. */
  FEDERATION_QUEUE?: Queue;
  /** 'true' lets federation talk to private addresses over http (local development only). */
  FEDERATION_ALLOW_PRIVATE_ADDRESS?: string;
  /**
   * Service binding to the OGP image Worker (apps/ogp). Optional: without it pages use the
   * site-wide OGP image.
   */
  OGP?: Fetcher;
  /**
   * Workers Rate Limiting bindings (wrangler "ratelimits") for the per-connection MCP burst
   * limits: every tool call (MCP_CALL_LIMITER, 60 per 60 s) and write tools (MCP_WRITE_LIMITER,
   * 10 per 60 s). Optional: without them a fixed one-minute window in KV is used.
   */
  MCP_CALL_LIMITER?: RateLimit;
  MCP_WRITE_LIMITER?: RateLimit;
  /**
   * Cloudflare Turnstile keys of the contact forms: the site key is a var, the secret key a secret
   * (wrangler secret put TURNSTILE_SECRET_KEY). Without both, no contact form can be enabled and
   * their pages are not shown.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /**
   * Workers Rate Limiting binding for contact form submissions per IP address (5 per 60 s).
   * Optional: without it only the daily limit per form applies.
   */
  CONTACT_LIMITER?: RateLimit;
  /**
   * Workers Rate Limiting binding for reaction changes per user (30 per 60 s). Optional: without
   * it only the hourly limit of new reactions (D1) applies.
   */
  REACTION_LIMITER?: RateLimit;
  /**
   * Cloudflare Web Analytics site token (a var; it is public, the beacon shows it in the page).
   * Optional: with it the blog's public pages load the beacon, without it nothing is added.
   */
  CF_WEB_ANALYTICS_TOKEN?: string;
  /**
   * Workers Rate Limiting binding for site searches per IP address (20 per 60 s, design §4.3).
   * Optional: without it searches are limited only by the query length and page caps.
   */
  SEARCH_LIMITER?: RateLimit;
}
