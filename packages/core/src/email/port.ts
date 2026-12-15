/** One transactional message. Every mAIblog email has a plain-text and an HTML body. */
export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Reply-To (e.g. the unverified address a contact form visitor typed); no line breaks. */
  replyTo?: string;
}

/**
 * Sends transactional email (password reset, address verification, invites). Implemented by the
 * server: Cloudflare Email Sending in production, the console elsewhere.
 */
export interface EmailPort {
  /** Whether messages actually leave the instance (false for the console adapter). */
  readonly delivers: boolean;
  send(message: OutgoingEmail): Promise<void>;
}

/** Thrown by a rate-limited EmailPort when the recipient already got too many messages. */
export class EmailRateLimitError extends Error {
  readonly scope: 'minute' | 'day';

  constructor(scope: 'minute' | 'day') {
    super(
      scope === 'minute'
        ? 'an email was sent to this address less than a minute ago'
        : 'too many emails were sent to this address today',
    );
    this.name = 'EmailRateLimitError';
    this.scope = scope;
  }
}
