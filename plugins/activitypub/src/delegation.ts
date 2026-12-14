import {
  getKeyOwner,
  signRequest,
  verifyRequest,
  type Context,
  type DocumentLoader,
  type KeyCache,
} from '@fedify/fedify';
import type { CryptographicKey, Multikey } from '@fedify/vocab';
import { validatePublicUrl } from '@fedify/vocab-runtime';
import { DomainError } from '@m-ai-blog/core';
import { Temporal } from 'temporal-polyfill';
import type { ApStore } from './store.ts';
import type { ApData } from './types.ts';

// Delegated editing, option C of design §7.2: the grant row on the author's server is the
// authority and a member of the grantee org authenticates with the HTTP Signature of its
// own actor key (the one ActivityPub already uses).

/** Names the org the signer acts for; part of the signed headers. */
export const ORG_HEADER = 'mai-org-actor';
/** Allowed clock skew of the signed Date, each way (design §7.3). */
export const TIME_WINDOW_MINUTES = 5;
/** A cached "not a member" answer older than this is checked again right away. */
const MISS_REFRESH_MS = 15_000;
const MAX_MEMBERS = 5000;
const KEY_TTL_MS = 10 * 60_000;

/** The member collection of an org actor (same software only: `<actor>/members`). */
export const membersUrlOf = (orgActorUri: string): string =>
  `${orgActorUri.replace(/\/+$/, '')}/members`;

/** Public keys of signers, kept per isolate. A failed verification refetches the key once. */
export class MemoryKeyCache implements KeyCache {
  readonly #keys = new Map<string, { key: CryptographicKey | Multikey | null; at: number }>();

  async get(keyId: URL): Promise<CryptographicKey | Multikey | null | undefined> {
    const entry = this.#keys.get(keyId.href);
    if (!entry) return undefined;
    if (Date.now() - entry.at > KEY_TTL_MS) {
      this.#keys.delete(keyId.href);
      return undefined;
    }
    return entry.key;
  }

  async set(keyId: URL, key: CryptographicKey | Multikey | null): Promise<void> {
    // Unavailable keys are not remembered: the next request simply asks again.
    if (key === null) this.#keys.delete(keyId.href);
    else this.#keys.set(keyId.href, { key, at: Date.now() });
  }
}

export interface VerifyDeps {
  documentLoader: DocumentLoader;
  contextLoader?: DocumentLoader;
  /**
   * A loader that does not answer from a cache. When the signature does not verify with
   * what is cached (key or actor document), the key is fetched through it, once.
   */
  freshDocumentLoader?: DocumentLoader;
  keyCache?: KeyCache;
  now?: () => Date;
}

export type SignatureFailure =
  /** No (draft-cavage) Signature header. */
  | 'unsigned'
  /** The org header is missing or is not an actor URL. */
  | 'org_missing'
  /** A header that must be covered by the signature is not. */
  | 'headers_not_signed'
  /** Bad signature, bad digest, or a Date outside the ±5 minute window. */
  | 'invalid_signature'
  /** The key's owner could not be confirmed. */
  | 'unknown_signer';

export type VerifiedSignature =
  | { ok: true; signerActorUri: string; orgActorUri: string }
  | { ok: false; reason: SignatureFailure };

const signedHeadersOf = (signature: string): string[] =>
  (/(?:^|,)\s*headers="([^"]*)"/.exec(signature)?.[1] ?? '').toLowerCase().split(/\s+/);

/**
 * Authenticates a delegated edit request. The signature must cover the request target,
 * Host, Date, the org header, If-Match when present and the body digest when there is a
 * body; Fedify checks the digest and the time window. When the signature does not verify
 * with a cached key, the key is fetched again, once (key rotation, design §7.3).
 */
export async function verifyDelegatedRequest(
  request: Request,
  deps: VerifyDeps,
): Promise<VerifiedSignature> {
  const signature = request.headers.get('signature');
  // One signature scheme only, so the covered-header check below cannot be sidestepped.
  if (!signature || request.headers.has('signature-input'))
    return { ok: false, reason: 'unsigned' };
  const org = request.headers.get(ORG_HEADER)?.trim();
  let orgActorUri: string;
  try {
    const url = new URL(org ?? '');
    if (!/^https?:$/.test(url.protocol)) throw new Error('not http');
    orgActorUri = url.href;
  } catch {
    return { ok: false, reason: 'org_missing' };
  }
  const covered = new Set(signedHeadersOf(signature));
  const required = ['(request-target)', 'host', 'date', ORG_HEADER];
  if (request.headers.has('if-match')) required.push('if-match');
  if (request.method !== 'GET' && request.method !== 'HEAD') required.push('digest');
  if (required.some((name) => !covered.has(name))) {
    return { ok: false, reason: 'headers_not_signed' };
  }
  const now = deps.now?.();
  const verify = (documentLoader: DocumentLoader, keyCache?: KeyCache) =>
    verifyRequest(request, {
      documentLoader,
      ...(deps.contextLoader && { contextLoader: deps.contextLoader }),
      ...(keyCache && { keyCache }),
      timeWindow: { minutes: TIME_WINDOW_MINUTES },
      ...(now && {
        currentTime: Temporal.Instant.fromEpochMilliseconds(
          now.getTime(),
        ) as unknown as globalThis.Temporal.Instant,
      }),
    });
  let documentLoader = deps.documentLoader;
  let key = await verify(documentLoader, deps.keyCache);
  if (!key && deps.freshDocumentLoader) {
    documentLoader = deps.freshDocumentLoader;
    key = await verify(documentLoader);
    if (key?.id) await deps.keyCache?.set(key.id, key);
  }
  if (!key) return { ok: false, reason: 'invalid_signature' };
  // The key document names its owner; the owner's actor document must list the key back.
  const owner = await getKeyOwner(key, {
    documentLoader,
    ...(deps.contextLoader && { contextLoader: deps.contextLoader }),
  });
  if (!owner?.id) return { ok: false, reason: 'unknown_signer' };
  return { ok: true, signerActorUri: owner.id.href, orgActorUri };
}

const itemIds = (document: unknown): string[] => {
  const doc = document as { orderedItems?: unknown; items?: unknown } | null;
  const items = doc?.orderedItems ?? doc?.items;
  if (!Array.isArray(items)) return [];
  return items
    .slice(0, MAX_MEMBERS)
    .flatMap((item) =>
      typeof item === 'string'
        ? [item]
        : typeof (item as { id?: unknown } | null)?.id === 'string'
          ? [(item as { id: string }).id]
          : [],
    );
};

/**
 * Who belongs to a grantee org, according to the member collection that org publishes.
 * Cached for a short time: that TTL is how long a removed member keeps access.
 */
export class MemberDirectory {
  readonly #store: ApStore;
  readonly #deps: {
    documentLoader: DocumentLoader;
    ttlSeconds: () => Promise<number>;
    now?: () => Date;
  };

  constructor(
    store: ApStore,
    deps: { documentLoader: DocumentLoader; ttlSeconds: () => Promise<number>; now?: () => Date },
  ) {
    this.#store = store;
    this.#deps = deps;
  }

  async #fetch(orgActorUri: string, at: number): Promise<string[] | null> {
    try {
      const loaded = await this.#deps.documentLoader(membersUrlOf(orgActorUri));
      const members = itemIds(loaded.document);
      await this.#store.setMemberCache(orgActorUri, members, at);
      return members;
    } catch (error) {
      console.warn('member collection lookup failed', orgActorUri, error);
      return null;
    }
  }

  /** Fails closed: without a fresh answer from the org, nobody counts as a member. */
  async isMember(orgActorUri: string, actorUri: string): Promise<boolean> {
    const now = (this.#deps.now?.() ?? new Date()).getTime();
    const ttl = (await this.#deps.ttlSeconds()) * 1000;
    const cached = await this.#store.getMemberCache(orgActorUri);
    const age = cached ? now - cached.fetchedAt : Infinity;
    if (cached && age >= 0 && age < ttl) {
      if (cached.members.includes(actorUri)) return true;
      // Someone who just joined should not wait for the TTL.
      if (age < MISS_REFRESH_MS) return false;
    }
    const members = await this.#fetch(orgActorUri, now);
    return members?.includes(actorUri) ?? false;
  }
}

/** Path every delegated edit API lives under, on the grantor's own origin. */
export const DELEGATED_API_PATH = '/api/federated/posts/';

/**
 * The URL a signed call may go to, or a refusal. A grant is written by another server, so
 * its API URL is only used when it is the delegated edit API on the grantor's own origin,
 * over https, at a public address (the same check Fedify applies to documents it loads).
 * `allowPrivate` is the FEDERATION_ALLOW_PRIVATE_ADDRESS switch of local development.
 *
 * The address is resolved here and again by the fetch that follows, so a host could answer
 * differently the second time (DNS rebinding). On Cloudflare Workers that gains nothing:
 * outbound fetch leaves through Cloudflare's network and cannot reach loopback or private
 * addresses of the deployment. A runtime that connects from inside a private network
 * (Node, Vercel, ...) must not rely on this check alone: it supplies an egress fetch that
 * validates the address it actually connects to (see `ApRuntime.fetch`).
 */
export async function safeRemoteUrl(
  apiUrl: string,
  grantorUri: string,
  path: string,
  options: { allowPrivate: boolean },
): Promise<URL> {
  const refuse = (message: string) =>
    new DomainError('invalid_state', message, { reason: 'remote_address_refused' });
  let base: URL;
  let grantor: URL;
  try {
    base = new URL(apiUrl);
    grantor = new URL(grantorUri);
  } catch {
    throw refuse('the grant names no usable API');
  }
  if (base.origin !== grantor.origin) throw refuse("the API is not on the grantor's server");
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !/^\/api\/federated\/posts\/[A-Za-z0-9_-]+$/.test(base.pathname) ||
    !/^(\/[a-z]+)?$/.test(path)
  ) {
    throw refuse('the grant names no usable API');
  }
  const url = new URL(`${base.href}${path}`);
  if (options.allowPrivate) return url;
  if (url.protocol !== 'https:') throw refuse('the remote API is not served over https');
  try {
    await validatePublicUrl(url.href);
  } catch {
    throw refuse('the remote API is not at a public address');
  }
  return url;
}

export interface SignedCall {
  url: string;
  method: 'GET' | 'PUT' | 'POST';
  orgActorUri: string;
  ifMatch?: string | null;
  body?: unknown;
}

/** Builds the request a member's server sends on the member's behalf, signed with the member's key. */
export async function signDelegatedRequest(
  c: Context<ApData>,
  memberActorId: string,
  call: SignedCall,
  now?: Date,
): Promise<Request> {
  const pairs = await c.getActorKeyPairs(memberActorId);
  const rsa = pairs.find((pair) => pair.privateKey.algorithm.name === 'RSASSA-PKCS1-v1_5');
  if (!rsa) {
    throw new DomainError('invalid_state', 'this account has no signing key', {
      reason: 'actor_required',
    });
  }
  const headers = new Headers({ accept: 'application/json', [ORG_HEADER]: call.orgActorUri });
  if (call.ifMatch) headers.set('if-match', `"${call.ifMatch}"`);
  let body: string | undefined;
  if (call.body !== undefined) {
    body = JSON.stringify(call.body);
    headers.set('content-type', 'application/json');
  }
  const request = new Request(call.url, { method: call.method, headers, ...(body && { body }) });
  return signRequest(request, rsa.privateKey, rsa.keyId, {
    spec: 'draft-cavage-http-signatures-12',
    ...(now && {
      currentTime: Temporal.Instant.fromEpochMilliseconds(
        now.getTime(),
      ) as unknown as globalThis.Temporal.Instant,
    }),
  });
}
