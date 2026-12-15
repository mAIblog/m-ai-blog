import {
  rateLimitedEmail,
  systemClock,
  type EmailPort,
  type KeyValueStore,
  type OutgoingEmail,
} from '@m-ai-blog/core';
import { isPublicDeployment } from './deployment.ts';
import type { ServerEnv } from './env.ts';

export interface MailAddress {
  name: string;
  email: string;
}

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Parses MAIL_FROM: "Name <addr@domain>" or a bare address (named "mAIblog"). */
export function parseMailFrom(value: string | undefined): MailAddress | null {
  const raw = value?.trim();
  if (!raw) return null;
  const named = /^(.*?)\s*<([^<>]+)>$/.exec(raw);
  const email = (named ? named[2] : raw)?.trim() ?? '';
  if (!ADDRESS.test(email)) return null;
  const name = named?.[1]?.trim().replace(/^"(.*)"$/, '$1') || 'mAIblog';
  return { name, email };
}

/** Cloudflare Email Sending through the Workers binding (env.EMAIL.send with a message builder). */
export function cloudflareEmail(binding: SendEmail, from: MailAddress): EmailPort {
  return {
    delivers: true,
    async send(message: OutgoingEmail) {
      await binding.send({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.replyTo && { replyTo: message.replyTo }),
      });
    },
  };
}

/**
 * Local development / no sender configured: prints the message (and its links) to the log. With
 * hideBody only the headers are printed (contact messages: visitors' text stays out of the logs).
 */
export function consoleEmail(
  log: (line: string) => void = console.log,
  options: { hideBody?: boolean } = {},
): EmailPort {
  return {
    delivers: false,
    async send(message: OutgoingEmail) {
      log(
        [
          '──── mail (not sent: EMAIL / MAIL_FROM not configured) ────',
          `To: ${message.to}`,
          `Subject: ${message.subject}`,
          ...(message.replyTo ? [`Reply-To: ${message.replyTo}`] : []),
          '',
          options.hideBody ? '(本文はログに出しません)' : message.text,
          '────────────────────────────────────────────────────────────',
        ].join('\n'),
      );
    },
  };
}

/** Whether this deployment really sends email (binding and a valid MAIL_FROM). */
export const emailDelivers = (env: Pick<ServerEnv, 'EMAIL' | 'MAIL_FROM'>): boolean =>
  Boolean(env.EMAIL && parseMailFrom(env.MAIL_FROM));

const mailers = new WeakMap<object, EmailPort>();
const contactMailers = new WeakMap<object, EmailPort>();

const baseMailer = (env: ServerEnv): EmailPort => {
  const from = parseMailFrom(env.MAIL_FROM);
  return env.EMAIL && from ? cloudflareEmail(env.EMAIL, from) : consoleEmail();
};

/**
 * The instance mailer: Cloudflare Email Sending when configured, the console otherwise; rate
 * limited per recipient (1 per minute, 10 per day) when KV is bound.
 */
export function mailerFor(env: ServerEnv): EmailPort {
  let mailer = mailers.get(env);
  if (!mailer) {
    const inner = baseMailer(env);
    mailer = env.KV ? rateLimitedEmail(inner, env.KV as KeyValueStore, systemClock) : inner;
    mailers.set(env, mailer);
  }
  return mailer;
}

/**
 * A deployed instance without EMAIL / MAIL_FROM: sending fails, so the message counts as not
 * delivered (and is retried, then given up) instead of looking sent while only reaching the log.
 */
function undeliverableEmail(): EmailPort {
  return {
    delivers: false,
    async send() {
      throw new Error('email is not configured (EMAIL / MAIL_FROM)');
    },
  };
}

/**
 * Mailer for contact form messages. They only ever go to verified owners / admins chosen in the
 * form settings and each form is capped per day (CONTACT_DAILY_LIMIT), so the per-recipient limit
 * of mailerFor is not applied: it would drop messages and use up the quota that password resets
 * to the same admin need.
 */
export function contactMailerFor(env: ServerEnv): EmailPort {
  let mailer = contactMailers.get(env);
  if (!mailer) {
    mailer = emailDelivers(env)
      ? baseMailer(env)
      : isPublicDeployment(env.BETTER_AUTH_URL)
        ? undeliverableEmail()
        : consoleEmail(console.log, { hideBody: true });
    contactMailers.set(env, mailer);
  }
  return mailer;
}
