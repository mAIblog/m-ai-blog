import {
  DomainError,
  isDomainError,
  type EditGrantRecord,
  type PostRecord,
  type Principal,
  type RevisionRecord,
} from '@m-ai-blog/core';
import type { PluginRequestEnv } from '@m-ai-blog/plugin-sdk';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { postPageUrl } from './objects.ts';
import type { ApRuntime } from './runtime.ts';
import { PLUGIN_NAME } from './settings.ts';
import { DELEGATED_API_PATH, GRANT_PATH } from './syndication.ts';

type Env = { Bindings: PluginRequestEnv };

const API = `/api/plugins/${PLUGIN_NAME}`;

const text = (max: number) => z.string().trim().min(1).max(max);
const changeMeta = {
  changeNote: z.string().max(500).nullable().optional(),
  changeKind: z.enum(['major', 'minor']).nullable().optional(),
};

const offerSchema = z.object({ org: text(500) });
const grantSchema = z.object({
  org: text(500),
  operations: z
    .array(z.enum(['suggest', 'edit', 'publish']))
    .min(1)
    .max(3),
  expiresInDays: z.number().int().min(1).max(365),
  allowedMembers: z.array(text(500)).max(100).optional(),
});
const draftSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  bodyMd: z.string().max(500_000).optional(),
  frontmatter: z.record(z.string(), z.unknown()).nullable().optional(),
});
const suggestionsSchema = z.object({
  suggestions: z
    .array(
      z.object({
        rangeStart: z.number().int().min(0),
        rangeEnd: z.number().int().min(0),
        replacement: z.string().max(100_000),
        comment: z.string().max(2000).nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
});
const reviewSchema = z.object({ note: z.string().max(2000).nullable().optional(), ...changeMeta });
const publishSchema = z.object(changeMeta);
const revisionId = z.string().min(1).max(64);

async function parse<T extends z.ZodType>(c: Context<Env>, schema: T): Promise<z.output<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new DomainError('validation', 'invalid request body', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data;
}

// If-Match: "<revisionId>" (the same form /api/posts accepts).
const ifMatchOf = (c: Context<Env>): string | null =>
  c.req.header('if-match')?.trim().replace(/^W\//, '').replace(/^"|"$/g, '') || null;

/** Routes of cross-server org publishing and delegated editing (design §7.1 - §7.3). */
export function registerSyndicationRoutes(
  app: Hono<Env>,
  runtime: ApRuntime,
  sessionOf: (c: Context<Env>) => Promise<Principal>,
): void {
  const { syndication } = runtime;
  const { delegation } = runtime.plugin.services;
  const repo = runtime.plugin.services.context.repo;

  // ---- author side: offers and grants of a local post ----
  app.get(`${API}/posts/:postId/syndication`, async (c) =>
    c.json(await syndication.overview(await sessionOf(c), c.req.param('postId'))),
  );

  app.post(`${API}/posts/:postId/placements`, async (c) => {
    const principal = await sessionOf(c);
    const { org } = await parse(c, offerSchema);
    return c.json(
      { placement: await syndication.offer(principal, c.req.param('postId'), org) },
      201,
    );
  });

  app.delete(`${API}/placements/:id`, async (c) => {
    await syndication.withdraw(await sessionOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

  app.post(`${API}/posts/:postId/grants`, async (c) => {
    const principal = await sessionOf(c);
    const { allowedMembers, ...input } = await parse(c, grantSchema);
    const grant = await syndication.grant(principal, c.req.param('postId'), {
      ...input,
      ...(allowedMembers && { allowedMembers }),
    });
    return c.json({ grant }, 201);
  });

  app.delete(`${API}/grants/:id`, async (c) =>
    c.json({ grant: await syndication.revoke(await sessionOf(c), c.req.param('id')) }),
  );

  // The grant as the grantee org reads it (named by the Offer that announced it).
  app.get(`${GRANT_PATH}:id`, async (c) => {
    const document = await syndication.grantDocument(c.req.param('id'));
    if (!document) return c.notFound();
    return c.body(JSON.stringify(document), 200, {
      'Content-Type': 'application/activity+json',
      'Cache-Control': 'no-store',
    });
  });

  // ---- org side: members, offered articles, received grants ----
  // The member collection the author's server checks delegated edits against.
  app.get('/users/:identifier/members', async (c) => {
    const identifier = c.req.param('identifier');
    const members = await syndication.memberUris(identifier);
    if (!members) return c.notFound();
    const id = `${runtime.context().getActorUri(identifier).href}/members`;
    return c.body(
      JSON.stringify({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id,
        type: 'OrderedCollection',
        totalItems: members.length,
        orderedItems: members,
      }),
      200,
      { 'Content-Type': 'application/activity+json', 'Cache-Control': 'no-store' },
    );
  });

  app.get(`${API}/blogs/:blogId/submissions`, async (c) =>
    c.json(await syndication.submissions(await sessionOf(c), c.req.param('blogId'))),
  );

  app.post(`${API}/submissions/:id/accept`, async (c) =>
    c.json({ submission: await syndication.decide(await sessionOf(c), c.req.param('id'), true) }),
  );

  app.post(`${API}/submissions/:id/reject`, async (c) =>
    c.json({ submission: await syndication.decide(await sessionOf(c), c.req.param('id'), false) }),
  );

  app.delete(`${API}/submissions/:id`, async (c) => {
    await syndication.unlist(await sessionOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

  app.get(`${API}/remote-grants`, async (c) =>
    c.json({
      grants: await syndication.remoteGrants(await sessionOf(c), c.req.query('blogId')),
    }),
  );

  // The remote post behind a grant, fetched with the member's signature.
  app.get(`${API}/remote-grants/:id`, async (c) => {
    const principal = await sessionOf(c);
    const id = c.req.param('id');
    const grant = await syndication.remoteGrant(principal, id);
    if (grant.state !== 'active') return c.json({ grant, remote: null });
    return c.json({
      grant,
      remote: await syndication.remoteCall(principal, id, { method: 'GET', path: '' }),
    });
  });

  app.put(`${API}/remote-grants/:id/draft`, async (c) => {
    const principal = await sessionOf(c);
    const { baseRevisionId, ...body } = await parse(
      c,
      draftSchema.extend({ baseRevisionId: revisionId }),
    );
    return c.json(
      await syndication.remoteCall(principal, c.req.param('id'), {
        method: 'PUT',
        path: '/draft',
        ifMatch: baseRevisionId,
        body,
      }),
    );
  });

  app.post(`${API}/remote-grants/:id/suggestions`, async (c) => {
    const principal = await sessionOf(c);
    const { revisionId: base, ...body } = await parse(c, suggestionsSchema.extend({ revisionId }));
    return c.json(
      await syndication.remoteCall(principal, c.req.param('id'), {
        method: 'POST',
        path: '/suggestions',
        ifMatch: base,
        body,
      }),
      201,
    );
  });

  for (const [action, schema] of [
    ['review', reviewSchema],
    ['publish', publishSchema],
  ] as const) {
    app.post(`${API}/remote-grants/:id/${action}`, async (c) => {
      const principal = await sessionOf(c);
      const { revisionId: base, ...body } = await parse(c, schema.extend({ revisionId }));
      return c.json(
        await syndication.remoteCall(principal, c.req.param('id'), {
          method: 'POST',
          path: `/${action}`,
          ifMatch: base,
          body,
        }),
      );
    });
  }

  app.delete(`${API}/remote-grants/:id`, async (c) => {
    await syndication.returnGrant(await sessionOf(c), c.req.param('id'));
    return c.body(null, 204);
  });

  // ---- author side: the delegated edit API (HTTP Signatures of the member's actor key) ----
  const postJson = async (post: PostRecord) => {
    const actor = await repo.getActor(post.ownerActorId);
    return {
      id: post.id,
      slug: post.slug,
      status: post.status,
      headRevisionId: post.headRevisionId,
      publishedRevisionId: post.publishedRevisionId,
      scheduledAt: post.scheduledAt,
      url: actor ? postPageUrl(runtime.context(), actor.handle, post.slug).href : null,
    };
  };
  const revisionJson = (revision: RevisionRecord) => ({
    id: revision.id,
    number: revision.number,
    title: revision.title,
    bodyMd: revision.bodyMd,
    frontmatter: revision.frontmatterJson,
    authorActorUri: revision.authorActorUri,
    createdAt: revision.createdAt,
  });
  const grantJson = (grant: EditGrantRecord) => ({
    id: grant.id,
    operations: grant.operations,
    allowedMembers: grant.allowedMembers,
    expiresAt: grant.expiresAt,
  });

  /** Runs a delegated operation for the verified signer; 401 without a valid signature. */
  const delegated = async (
    c: Context<Env>,
    run: (verified: Parameters<typeof delegation.getPost>[0], postId: string) => Promise<Response>,
  ): Promise<Response> => {
    const postId = c.req.param('postId') ?? '';
    const result = await syndication.verifyDelegation(c.req.raw, postId);
    if (!result.ok) {
      return c.json(
        {
          error: 'unauthorized',
          message: 'a valid HTTP Signature is required',
          reason: result.reason,
        },
        401,
      );
    }
    try {
      return await run(result.verified, postId);
    } catch (error) {
      // A write without If-Match is a missing precondition, not a missing permission.
      if (isDomainError(error) && error.details?.reason === 'precondition_required') {
        return c.json(
          {
            error: 'precondition_required',
            message: 'If-Match: "<head revision id>" is required',
            details: { reason: 'precondition_required' },
          },
          428,
        );
      }
      throw error;
    }
  };

  const FEDERATED = `${DELEGATED_API_PATH}:postId`;

  app.get(FEDERATED, (c) =>
    delegated(c, async (verified, postId) => {
      const { post, revision, grant } = await delegation.getPost(verified, postId);
      c.header('ETag', `"${revision.id}"`);
      return c.json({
        post: await postJson(post),
        revision: revisionJson(revision),
        grant: grantJson(grant),
      });
    }),
  );

  app.put(`${FEDERATED}/draft`, (c) =>
    delegated(c, async (verified, postId) => {
      const { frontmatter, ...body } = await parse(c, draftSchema);
      const result = await delegation.updateDraft(verified, postId, {
        ifMatch: ifMatchOf(c),
        ...(body.title !== undefined && { title: body.title }),
        ...(body.bodyMd !== undefined && { bodyMd: body.bodyMd }),
        ...(frontmatter !== undefined && { frontmatter }),
      });
      c.header('ETag', `"${result.revision.id}"`);
      return c.json(
        {
          post: await postJson(result.post),
          revision: revisionJson(result.revision),
          grant: grantJson(result.grant),
          created: result.created,
        },
        result.created ? 201 : 200,
      );
    }),
  );

  app.post(`${FEDERATED}/suggestions`, (c) =>
    delegated(c, async (verified, postId) => {
      const { suggestions } = await parse(c, suggestionsSchema);
      const created = await delegation.suggest(verified, postId, {
        ifMatch: ifMatchOf(c),
        items: suggestions.map(({ comment, ...item }) => ({ ...item, comment: comment ?? null })),
      });
      return c.json({ suggestions: created.map((s) => ({ id: s.id, status: s.status })) }, 201);
    }),
  );

  app.post(`${FEDERATED}/review`, (c) =>
    delegated(c, async (verified, postId) => {
      const body = await parse(c, reviewSchema);
      const post = await delegation.requestReview(verified, postId, {
        ifMatch: ifMatchOf(c),
        ...(body.note !== undefined && { note: body.note }),
        ...(body.changeNote !== undefined && { changeNote: body.changeNote }),
        ...(body.changeKind !== undefined && { changeKind: body.changeKind }),
      });
      return c.json({ post: await postJson(post) });
    }),
  );

  app.post(`${FEDERATED}/publish`, (c) =>
    delegated(c, async (verified, postId) => {
      const body = await parse(c, publishSchema);
      const result = await delegation.publish(verified, postId, {
        ifMatch: ifMatchOf(c),
        ...(body.changeNote !== undefined && { changeNote: body.changeNote }),
        ...(body.changeKind !== undefined && { changeKind: body.changeKind }),
      });
      return c.json({ post: await postJson(result.post), dispatch: result.dispatch });
    }),
  );
}
