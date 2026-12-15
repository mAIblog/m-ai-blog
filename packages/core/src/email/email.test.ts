import { describe, expect, it } from 'vite-plus/test';
import type { KeyValueStore } from '../ports.ts';
import { EmailRateLimitError, type EmailPort, type OutgoingEmail } from './port.ts';
import { rateLimitedEmail } from './rate-limit.ts';
import {
  changeEmailConfirmationEmail,
  inviteEmail,
  resetPasswordEmail,
  verifyEmailEmail,
} from './templates.ts';

class MapKv implements KeyValueStore {
  readonly map = new Map<string, string>();
  async get(key: string) {
    return this.map.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.map.set(key, value);
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

const capture = () => {
  const sent: OutgoingEmail[] = [];
  const port: EmailPort = {
    delivers: true,
    async send(message) {
      sent.push(message);
    },
  };
  return { sent, port };
};

const mail = (to: string): OutgoingEmail => ({ to, subject: 's', text: 't', html: 'h' });

describe('rateLimitedEmail', () => {
  it('allows one message per minute per address (case-insensitive)', async () => {
    let now = new Date('2026-12-15T00:00:00Z');
    const { sent, port } = capture();
    const kv = new MapKv();
    const limited = rateLimitedEmail(port, kv, { now: () => now });
    await limited.send(mail('a@x.test'));
    await expect(limited.send(mail('A@X.test'))).rejects.toMatchObject({ scope: 'minute' });
    await limited.send(mail('b@x.test')); // other addresses are not affected
    now = new Date(now.getTime() + 61_000);
    await limited.send(mail('a@x.test'));
    expect(sent.map((m) => m.to)).toEqual(['a@x.test', 'b@x.test', 'a@x.test']);
    // Addresses are not stored in KV, only their hash.
    expect([...kv.map.keys()].join(' ')).not.toContain('x.test');
  });

  it('caps messages per address per day', async () => {
    let now = new Date('2026-12-15T00:00:00Z');
    const { sent, port } = capture();
    const limited = rateLimitedEmail(
      port,
      new MapKv(),
      { now: () => now },
      {
        intervalSeconds: 60,
        perDay: 3,
      },
    );
    for (let i = 0; i < 3; i++) {
      await limited.send(mail('a@x.test'));
      now = new Date(now.getTime() + 120_000);
    }
    const error = await limited.send(mail('a@x.test')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailRateLimitError);
    expect((error as EmailRateLimitError).scope).toBe('day');
    now = new Date('2026-12-16T00:00:01Z');
    await limited.send(mail('a@x.test'));
    expect(sent).toHaveLength(4);
  });
});

describe('email templates', () => {
  const origin = 'https://blog.maiblog.dev';

  it('are bilingual, branded, and carry the link in text and HTML', () => {
    const url =
      'https://blog.maiblog.dev/api/auth/reset-password/tok?callbackURL=%2Freset-password';
    for (const content of [
      resetPasswordEmail({ url, origin, expiresInMinutes: 60 }),
      verifyEmailEmail({ url, origin }),
      changeEmailConfirmationEmail({ newEmail: 'n@x.test', url, origin }),
      inviteEmail({
        siteName: 'mAIblog',
        inviterName: 'Root',
        url,
        origin,
        role: 'member',
        expiresAt: new Date('2026-12-22T00:00:00Z'),
      }),
    ]) {
      expect(content.subject).toMatch(/^\[mAIblog\] .+ \/ [A-Za-z]/);
      expect(content.text).toContain(url);
      expect(content.text).toContain('mAIblog');
      expect(content.html).toContain(url.replace(/&/g, '&amp;'));
      expect(content.html).toContain('<html lang="ja">');
    }
  });

  it('escapes user-controlled text in HTML', () => {
    const content = changeEmailConfirmationEmail({
      newEmail: '<script>alert(1)</script>@x.test',
      url: 'https://x.test/?a=1&b="2"',
      origin,
    });
    expect(content.html).not.toContain('<script>');
    expect(content.html).toContain('&lt;script&gt;');
    expect(content.html).toContain('a=1&amp;b=&quot;2&quot;');
  });

  it('auth emails use a generic greeting, never the account name', () => {
    const url = 'https://blog.maiblog.dev/x';
    for (const content of [
      resetPasswordEmail({ url, origin, expiresInMinutes: 60 }),
      verifyEmailEmail({ url, origin }),
      changeEmailConfirmationEmail({ newEmail: 'n@x.test', url, origin }),
    ]) {
      expect(content.text).toContain('mAIblog からのお知らせです。');
      expect(content.text).not.toContain('さん');
    }
  });
});
