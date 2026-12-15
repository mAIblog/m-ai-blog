import type { HookBus } from '../hooks.ts';
import type {
  BlobStore,
  Clock,
  FederationPort,
  JobQueue,
  KeyValueStore,
  PostMetaPort,
  Renderer,
  TranslationPort,
} from '../ports.ts';
import type { Repository } from '../repository.ts';

export const DEFAULT_UPLOAD_MIMES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
] as const;

export interface ServiceConfig {
  /** 'queue' sends a delayed job; 'immediate' publishes inline right after approval (dev). */
  publishMode: 'queue' | 'immediate';
  maxUploadBytes: number;
  uploadTokenTtlSeconds: number;
  allowedUploadMimes: readonly string[];
  /** HMAC key for signed preview URLs; previews are disabled without it. */
  previewSecret: string | null;
  previewTtlSeconds: number;
  /** BOOTSTRAP_TOKEN: when set, only a sign-up presenting it can become the first admin. */
  bootstrapToken: string | null;
  /**
   * Refuse token-less bootstrap even when no token is configured (public deployments): the
   * instance then stays closed until BOOTSTRAP_TOKEN is set.
   */
  requireBootstrapToken: boolean;
  /**
   * Approving posts and issuing instance invites need a verified email address. On when the
   * instance can actually send email (otherwise nobody could ever verify).
   */
  requireVerifiedEmail: boolean;
  /**
   * Turnstile site key of the contact forms, set only when the secret key is configured too.
   * Without it no contact form can be enabled and their pages are not shown (fail closed).
   */
  contactCaptchaSiteKey: string | null;
  /**
   * Contact forms may email recipients: the instance really sends email, or it runs locally
   * (where messages go to the console). Otherwise forms with email recipients cannot be enabled.
   */
  contactEmailAvailable: boolean;
}

export const defaultServiceConfig: ServiceConfig = {
  publishMode: 'queue',
  maxUploadBytes: 10 * 1024 * 1024,
  uploadTokenTtlSeconds: 15 * 60,
  allowedUploadMimes: DEFAULT_UPLOAD_MIMES,
  previewSecret: null,
  previewTtlSeconds: 24 * 60 * 60,
  bootstrapToken: null,
  requireBootstrapToken: false,
  requireVerifiedEmail: false,
  contactCaptchaSiteKey: null,
  contactEmailAvailable: false,
};

export interface ServiceContext {
  repo: Repository;
  renderer: Renderer;
  hooks: HookBus;
  clock: Clock;
  blobs: BlobStore | null;
  jobs: JobQueue | null;
  /** Short-lived tokens (e.g. deliver_now confirmations); null disables what needs it. */
  kv: KeyValueStore | null;
  config: ServiceConfig;
  /** Set by the plugin host once a plugin provides federation; null otherwise. */
  federation: FederationPort | null;
  /** Set by the plugin host once a plugin provides translation groups; null otherwise. */
  translations: TranslationPort | null;
  /** Set by the plugin host once a plugin provides per-post presentation; null otherwise. */
  postMeta: PostMetaPort | null;
}
