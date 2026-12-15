export type DomainErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'invalid_state'
  | 'validation'
  | 'gone'
  | 'payload_too_large'
  | 'unsupported_media_type'
  /** An agent hit a burst or daily limit (details: RateLimitDetails, HTTP 429). */
  | 'rate_limited';

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: DomainErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

export const isDomainError = (error: unknown): error is DomainError => error instanceof DomainError;

export const notFound = (what: string): DomainError =>
  new DomainError('not_found', `${what} not found`);

export const forbidden = (message = 'forbidden'): DomainError =>
  new DomainError('forbidden', message);
