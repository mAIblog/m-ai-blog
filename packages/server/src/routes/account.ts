import {
  ACCOUNT_DELETION_TOKEN_TTL_SECONDS,
  accountDeletionEmail,
  DomainError,
  EmailRateLimitError,
  type BlogExport,
  type RevisionRecord,
} from '@m-ai-blog/core';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { betterAuthAccountAuth, type AccountAuth } from '../account-auth.ts';
import { getAuth } from '../auth.ts';
import { parseJson } from '../http.ts';
import { principalOf, requireWebSession } from '../middleware/principal.ts';
import { oauthHelpers, publicOrigin } from '../oauth/provider.ts';
import type { AppEnv } from '../types.ts';

/** A sign-in this recent (a passkey, or any other way) counts as re-authentication. */
export const REAUTH_FRESH_SECONDS = 5 * 60;
/** Wrong passwords / tokens before the deletion endpoint stops answering for a while. */
const MAX_REAUTH_ATTEMPTS = 5;
const REAUTH_ATTEMPTS_WINDOW_SECONDS = 15 * 60;
/** Images put into a blog export; the rest is listed in export.json as skipped. */
export const EXPORT_MEDIA_LIMIT_BYTES = 64 * 1024 * 1024;

const accountAuthOf = (c: Context<AppEnv>): AccountAuth =>
  c.var.accountAuth ?? betterAuthAccountAuth(getAuth(c.env));

/**
 * State-changing requests must come from the site itself: the session cookie is SameSite=Lax,
 * and this also refuses a cross-site Origin / Sec-Fetch-Site and non-JSON bodies.
 */
const sameOriginJson = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('origin');
    if (
      (origin && origin !== publicOrigin(c.env ?? {}, c.req.url)) ||
      c.req.header('sec-fetch-site') === 'cross-site'
    ) {
      return c.json({ error: 'forbidden', reason: 'cross_origin' }, 403);
    }
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
      return c.json({ error: 'unsupported_media_type', message: 'send JSON' }, 415);
    }
  }
  await next();
});

/** Grants (and with them every access / refresh token) of the user's agent connections. */
async function revokeAgentConnections(c: Context<AppEnv>, userId: string): Promise<void> {
  // Without the OAuth store (API tests) nobody could have connected an agent.
  if (!c.env?.OAUTH_KV) return;
  const helpers = await oauthHelpers(c.env, publicOrigin(c.env, c.req.url));
  for (let round = 0; round < 50; round += 1) {
    const page = await helpers.listUserGrants(userId, { limit: 100 });
    if (page.items.length === 0) return;
    for (const grant of page.items) await helpers.revokeGrant(grant.id, userId);
  }
  throw new Error('agent connections could not all be revoked');
}

const deletionSchema = z.object({
  /** The handle of the user's own blog (or the email address when there is none). */
  confirmation: z.string().min(1).max(320),
  password: z.string().min(1).max(1024).optional(),
  /** From the confirmation email. */
  token: z.string().min(1).max(128).optional(),
});

/** /api/account: account deletion (design §3.1). Web sessions only, never agent tokens. */
export const accountRoutes = new Hono<AppEnv>()
  .use(requireWebSession())
  .use(sameOriginJson)
  .get('/deletion', async (c) => {
    const principal = principalOf(c);
    const plan = await c.var.services.accounts.plan(principal);
    const createdAt = accountAuthOf(c).sessionCreatedAt(c);
    const now = c.var.services.context.clock.now().getTime();
    return c.json({
      ...plan,
      reauth: {
        freshSeconds: REAUTH_FRESH_SECONDS,
        sessionFresh: createdAt !== null && now - createdAt.getTime() < REAUTH_FRESH_SECONDS * 1000,
        emailDelivery: c.var.mailer.delivers,
      },
    });
  })
  .post('/deletion/email', async (c) => {
    const principal = principalOf(c);
    const { token, email } = await c.var.services.accounts.issueDeletionToken(principal);
    const origin = publicOrigin(c.env ?? {}, c.req.url);
    const url = new URL('/account', origin);
    url.searchParams.set('delete_token', token);
    url.hash = 'account-delete';
    try {
      await c.var.mailer.send({
        to: email,
        ...accountDeletionEmail({
          url: url.toString(),
          origin,
          expiresInMinutes: ACCOUNT_DELETION_TOKEN_TTL_SECONDS / 60,
        }),
      });
    } catch (error) {
      if (error instanceof EmailRateLimitError) {
        return c.json({ error: 'rate_limited', reason: `email_${error.scope}` }, 429);
      }
      console.error('account deletion email failed', error);
      return c.json({ error: 'internal_error', reason: 'email_failed' }, 500);
    }
    return c.json({ emailDelivery: c.var.mailer.delivers ? 'sent' : 'logged' });
  })
  .post('/deletion', async (c) => {
    const principal = principalOf(c);
    const input = await parseJson(c, deletionSchema);
    const { services } = c.var;
    const { repo, clock } = services.context;
    const auth = accountAuthOf(c);
    const result = await services.accounts.deleteAccount(
      principal,
      { confirmation: input.confirmation },
      {
        // Checked only after the plan and the confirmation passed, so a typo in the handle
        // does not use up the emailed token, and before anything changes.
        authorize: async () => {
          const checksSecret = input.password !== undefined || input.token !== undefined;
          if (checksSecret) {
            // Counted before the check and judged on the counter's own answer: one atomic
            // upsert in D1, so parallel requests cannot all read "4" and all get a guess.
            const attempt = await repo.hitReauthAttempt(
              principal.userId,
              clock.now(),
              REAUTH_ATTEMPTS_WINDOW_SECONDS * 1000,
            );
            if (attempt > MAX_REAUTH_ATTEMPTS) {
              throw new DomainError('rate_limited', 'too many attempts, try again later', {
                reason: 'too_many_attempts',
                retry_after: REAUTH_ATTEMPTS_WINDOW_SECONDS,
              });
            }
          }
          let reason: string | null = null;
          if (input.password !== undefined) {
            if (!(await auth.verifyPassword(c.req.raw.headers, input.password))) {
              reason = 'invalid_password';
            }
          } else if (input.token !== undefined) {
            if (!(await services.accounts.consumeDeletionToken(principal, input.token))) {
              reason = 'invalid_token';
            }
          } else {
            const createdAt = auth.sessionCreatedAt(c);
            const fresh =
              createdAt !== null &&
              clock.now().getTime() - createdAt.getTime() < REAUTH_FRESH_SECONDS * 1000;
            if (!fresh) reason = 'reauth_required';
          }
          if (reason) throw new DomainError('forbidden', 'confirm it is you first', { reason });
          if (checksSecret) await repo.clearReauthAttempts(principal.userId);
        },
        afterDelete: () => revokeAgentConnections(c, principal.userId),
      },
    );
    for (const cookie of await auth.expiredSessionCookies()) {
      c.header('Set-Cookie', cookie, { append: true });
    }
    return c.json({ deleted: true, ...result });
  });

const BOM = String.fromCharCode(0xfeff);
const FRONTMATTER = /^---[ \t]*\r?\n/;

/** The revision as a Markdown file; the title goes into frontmatter unless the body has one. */
const markdownOf = (revision: RevisionRecord): string => {
  const body = revision.bodyMd.startsWith(BOM) ? revision.bodyMd.slice(1) : revision.bodyMd;
  return FRONTMATTER.test(body)
    ? body
    : `---\ntitle: ${JSON.stringify(revision.title)}\n---\n\n${body}`;
};

const iso = (date: Date | null | undefined): string | null => (date ? date.toISOString() : null);

interface ExportedMedia {
  file: string;
  url: string;
  mime: string;
  size: number;
  filename: string | null;
}

async function buildExportZip(
  data: BlogExport,
  blobs: AppEnv['Variables']['services']['context']['blobs'],
  now: Date,
): Promise<Uint8Array<ArrayBuffer>> {
  const files: Zippable = {};
  const posts = data.posts.map(({ post, head, published }) => {
    const file = `posts/${post.slug}.md`;
    if (head) files[file] = strToU8(markdownOf(head));
    const publishedFile =
      published && published.id !== head?.id ? `posts/${post.slug}.published.md` : null;
    if (published && publishedFile) files[publishedFile] = strToU8(markdownOf(published));
    return {
      slug: post.slug,
      title: head?.title ?? published?.title ?? null,
      status: post.status,
      file: head ? file : null,
      publishedFile,
      headRevision: head?.number ?? null,
      publishedRevision: published?.number ?? null,
      frontmatter: head?.frontmatterJson ?? null,
      createdAt: iso(post.createdAt),
      updatedAt: iso(post.updatedAt),
      publishedAt: iso(post.publishedAt),
      scheduledAt: iso(post.scheduledAt),
    };
  });
  const media: ExportedMedia[] = [];
  const skippedMedia: Array<{ url: string; size: number; reason: 'too_large' | 'missing' }> = [];
  let total = 0;
  const assets = data.assets.toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const asset of assets) {
    const url = `/media/${asset.r2Key}`;
    if (total + asset.size > EXPORT_MEDIA_LIMIT_BYTES) {
      skippedMedia.push({ url, size: asset.size, reason: 'too_large' });
      continue;
    }
    const object = blobs ? await blobs.get(asset.r2Key) : null;
    if (!object) {
      skippedMedia.push({ url, size: asset.size, reason: 'missing' });
      continue;
    }
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
    total += bytes.byteLength;
    // Paths mirror the site, so /media/... links in the posts resolve inside the archive.
    const file = `media/${asset.r2Key}`;
    files[file] = [bytes, { level: 0 }];
    media.push({ file, url, mime: asset.mime, size: bytes.byteLength, filename: asset.filename });
  }
  files['export.json'] = strToU8(
    JSON.stringify(
      {
        format: 'maiblog-blog-export',
        version: 1,
        exportedAt: now.toISOString(),
        blog: {
          handle: data.actor.handle,
          kind: data.actor.kind,
          displayName: data.actor.displayName,
          title: data.blog.title,
          description: data.blog.description,
        },
        posts,
        media,
        skippedMedia,
      },
      null,
      2,
    ),
  );
  // zipSync allocates a fresh ArrayBuffer.
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}

/** GET /api/blogs/:blogId/export: posts (Markdown) and images of a blog as a zip. */
export const blogExportRoutes = new Hono<AppEnv>()
  .use('/:blogId/export', requireWebSession())
  .get('/:blogId/export', async (c) => {
    const { services } = c.var;
    const data = await services.blogs.exportBlog(principalOf(c), c.req.param('blogId'));
    const zip = await buildExportZip(data, services.context.blobs, services.context.clock.now());
    return new Response(zip, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${data.actor.handle}-export.zip"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
