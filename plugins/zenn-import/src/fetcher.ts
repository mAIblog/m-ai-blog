import { DomainError } from '@m-ai-blog/core';

// Outgoing requests of the importer. Only a fixed set of hosts (and path prefixes) can be reached,
// redirects are followed by hand and re-checked, and bodies are read up to a size limit.

export type FetchLike = (request: Request) => Promise<Response>;
/** Rejects URLs that resolve to private addresses (Fedify's validatePublicUrl by default). */
export type UrlValidator = (url: string) => Promise<void>;

interface AllowRule {
  host: string;
  path: RegExp;
}

const SEGMENT = '[A-Za-z0-9_.-]+';

/**
 * The only destinations of the importer: GitHub repository archives (github.com redirects them
 * to codeload.github.com), the Zenn API and the image CDNs Zenn serves uploads from.
 */
export const ALLOWED_DESTINATIONS: readonly AllowRule[] = [
  { host: 'github.com', path: new RegExp(`^/${SEGMENT}/${SEGMENT}/archive/`) },
  { host: 'codeload.github.com', path: new RegExp(`^/${SEGMENT}/${SEGMENT}/zip/`) },
  { host: 'zenn.dev', path: /^\/api\/articles(?:\/[A-Za-z0-9_-]+)?$/ },
  { host: 'static.zenn.studio', path: /^\/user-upload\// },
  { host: 'storage.googleapis.com', path: /^\/zenn-user-upload\// },
  { host: 'res.cloudinary.com', path: /^\/zenn\// },
];

const refuse = (message: string, reason = 'url_not_allowed') =>
  new DomainError('validation', message, { reason });

/** Parses and checks a URL against the allow-list; throws a validation error otherwise. */
export function checkAllowedUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw refuse('invalid URL');
  }
  if (url.protocol !== 'https:') throw refuse('only https URLs can be fetched');
  if (url.username || url.password) throw refuse('URLs with credentials are not allowed');
  if (url.port !== '') throw refuse('URLs with a port are not allowed');
  const host = url.hostname.toLowerCase();
  const allowed = ALLOWED_DESTINATIONS.some(
    (rule) => rule.host === host && rule.path.test(url.pathname),
  );
  if (!allowed) throw refuse(`${host} is not an allowed source for imports`);
  return url;
}

/** Whether an image URL is one the importer copies (Zenn's image CDNs). */
export function isZennImageUrl(raw: string): boolean {
  try {
    const url = checkAllowedUrl(raw);
    return ['static.zenn.studio', 'storage.googleapis.com', 'res.cloudinary.com'].includes(
      url.hostname,
    );
  } catch {
    return false;
  }
}

export interface FetchedBody {
  bytes: Uint8Array;
  contentType: string | null;
  url: string;
}

export class FetchFailedError extends DomainError {
  readonly status: number | null;

  constructor(message: string, status: number | null, reason = 'fetch_failed') {
    super('invalid_state', message, { reason, status });
    this.status = status;
  }
}

export interface SafeFetcherOptions {
  fetch?: FetchLike;
  validate?: UrlValidator;
  maxRedirects?: number;
  timeoutMs?: number;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new DomainError('payload_too_large', `the response is larger than ${maxBytes} bytes`, {
      reason: 'too_large',
    });
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new DomainError('payload_too_large', `the response is larger than ${maxBytes} bytes`, {
        reason: 'too_large',
      });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export class SafeFetcher {
  readonly #fetch: FetchLike;
  readonly #validate: UrlValidator | null;
  readonly #maxRedirects: number;
  readonly #timeoutMs: number;

  constructor(options: SafeFetcherOptions = {}) {
    this.#fetch = options.fetch ?? ((request) => fetch(request));
    this.#validate = options.validate ?? null;
    this.#maxRedirects = options.maxRedirects ?? 3;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** GET an allowed URL; redirects are allowed only to other allowed URLs. */
  async get(raw: string, options: { maxBytes: number; accept?: string }): Promise<FetchedBody> {
    let url = checkAllowedUrl(raw);
    for (let hop = 0; ; hop++) {
      if (this.#validate) {
        try {
          await this.#validate(url.href);
        } catch {
          throw refuse(`${url.hostname} does not resolve to a public address`, 'url_not_public');
        }
      }
      let response: Response;
      try {
        response = await this.#fetch(
          new Request(url.href, {
            redirect: 'manual',
            headers: {
              accept: options.accept ?? '*/*',
              'user-agent': 'm-ai-blog-zenn-import/0.1',
            },
            signal: AbortSignal.timeout(this.#timeoutMs),
          }),
        );
      } catch (error) {
        throw new FetchFailedError(`could not reach ${url.hostname}: ${String(error)}`, null);
      }
      if (REDIRECTS.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || hop >= this.#maxRedirects) {
          throw new FetchFailedError('too many redirects', response.status, 'too_many_redirects');
        }
        url = checkAllowedUrl(new URL(location, url));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new FetchFailedError(
          `${url.hostname} answered ${response.status}`,
          response.status,
          response.status === 404 ? 'not_found' : 'fetch_failed',
        );
      }
      return {
        bytes: await readLimited(response, options.maxBytes),
        contentType: response.headers.get('content-type'),
        url: url.href,
      };
    }
  }
}
