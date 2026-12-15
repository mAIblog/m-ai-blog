import { Offer, Reject } from '@fedify/vocab';
import { getDocumentLoader } from '@fedify/vocab-runtime';
import {
  DomainError,
  requireBlogCapability,
  requireSessionPrincipal,
  SOFTWARE_NAME,
  type BlogCapability,
  type BlogRecord,
  type EditGrantOperation,
  type EditGrantRecord,
  type PostRecord,
  type Principal,
  type SyndicatedArticle,
  type VerifiedDelegation,
} from '@m-ai-blog/core';
import {
  MemberDirectory,
  MemoryKeyCache,
  safeRemoteUrl,
  signDelegatedRequest,
  verifyDelegatedRequest,
  type SignatureFailure,
} from './delegation.ts';
import { articleUri, loadPublishedPost } from './objects.ts';
import { recipientOf } from './remote.ts';
import type { ApRuntime } from './runtime.ts';
import { PLUGIN_VERSION } from './settings.ts';
import type { PlacementRow, RemoteGrantRow, SubmissionRow, SubmissionStatus } from './store.ts';
import {
  buildGrantDocument,
  buildOffer,
  buildUndoOffer,
  grantOfferUriOf,
  grantUriOf,
  offerUriOf,
  sendAcceptance,
  sendRejection,
  sendUnlisting,
} from './syndication.ts';

const DAY_MS = 86_400_000;

export interface GrantRequest {
  /** `@org@host` or the org's URL. */
  org: string;
  operations: EditGrantOperation[];
  expiresInDays: number;
  /** `@user@host` or actor URLs; empty: every member of the org. */
  allowedMembers?: string[];
}

export interface RemoteCall {
  method: 'GET' | 'PUT' | 'POST';
  /** Appended to the grant's API URL: '', '/draft', '/suggestions', '/review', '/publish'. */
  path: string;
  ifMatch?: string | null;
  body?: unknown;
}

export interface GrantView extends EditGrantRecord {
  /** invalid: the member who granted it can no longer approve here, so requests are refused. */
  state: 'active' | 'expired' | 'revoked' | 'invalid';
  org: { uri: string; name: string; address: string; url: string } | null;
}

export type RemoteGrantView = RemoteGrantRow & { state: 'active' | 'expired' | 'revoked' };

const stateOf = (
  grant: { revokedAt: Date | number | null; expiresAt: Date | number },
  now: number,
): 'active' | 'expired' | 'revoked' =>
  grant.revokedAt !== null ? 'revoked' : Number(grant.expiresAt) <= now ? 'expired' : 'active';

const remoteFailure = (status: number, body: unknown): DomainError => {
  const parsed = (body ?? {}) as {
    message?: unknown;
    reason?: unknown;
    details?: { reason?: unknown; headRevisionId?: unknown };
  };
  const reason =
    typeof parsed.details?.reason === 'string'
      ? parsed.details.reason
      : typeof parsed.reason === 'string'
        ? parsed.reason
        : undefined;
  const message =
    typeof parsed.message === 'string' ? parsed.message : `the remote server answered ${status}`;
  const details = {
    remoteStatus: status,
    ...(reason && { reason }),
    ...(typeof parsed.details?.headRevisionId === 'string' && {
      headRevisionId: parsed.details.headRevisionId,
    }),
  };
  if (status === 401) {
    return new DomainError('forbidden', message, {
      ...details,
      reason: reason ?? 'remote_unauthorized',
    });
  }
  if (status === 403) return new DomainError('forbidden', message, details);
  if (status === 404) return new DomainError('not_found', message, details);
  if (status === 409 || status === 412) return new DomainError('conflict', message, details);
  if (status === 400 || status === 428) return new DomainError('validation', message, details);
  return new DomainError('invalid_state', message, {
    ...details,
    reason: reason ?? 'remote_error',
  });
};

/**
 * Cross-server org publishing and delegated editing (design §7.1 - §7.3) as the two
 * sides use it: the author's instance (placements, grants, the delegated edit API) and
 * the org's instance (submissions, received grants, signed calls to the author's API).
 */
export class SyndicationService {
  readonly #runtime: ApRuntime;
  readonly #keyCache = new MemoryKeyCache();

  constructor(runtime: ApRuntime) {
    this.#runtime = runtime;
  }

  get #repo() {
    return this.#runtime.plugin.services.context.repo;
  }

  get #store() {
    return this.#runtime.store;
  }

  #now(): Date {
    return this.#runtime.plugin.services.context.clock.now();
  }

  async #postFor(
    principal: Principal,
    postId: string,
    capability: BlogCapability,
  ): Promise<{ post: PostRecord; blog: BlogRecord }> {
    const post = await this.#repo.getPost(postId);
    if (!post || post.deletedAt) throw new DomainError('not_found', 'post not found');
    const blog = await this.#repo.getBlog(post.blogId);
    if (!blog) throw new DomainError('not_found', 'blog not found');
    await requireBlogCapability(this.#repo, blog, principal, capability);
    return { post, blog };
  }

  async #orgBlog(
    principal: Principal,
    orgActorId: string,
    capability: BlogCapability,
  ): Promise<BlogRecord> {
    const blog = await this.#repo.getBlogByActorId(orgActorId);
    if (!blog) throw new DomainError('not_found', 'blog not found');
    await requireBlogCapability(this.#repo, blog, principal, capability);
    return blog;
  }

  // ---- author side ----

  async overview(
    principal: Principal,
    postId: string,
  ): Promise<{ published: boolean; placements: PlacementRow[]; grants: GrantView[] }> {
    const { post, blog } = await this.#postFor(principal, postId, 'read_drafts');
    const now = this.#now().getTime();
    const grants = await this.#repo.listEditGrantsByPost(post.id);
    return {
      published: post.publishedRevisionId !== null,
      placements: await this.#store.listPlacements(post.id),
      grants: await Promise.all(
        grants.map(async (grant): Promise<GrantView> => {
          const org = await this.#repo.findRemoteActorByUri(grant.granteeActorUri);
          const state = stateOf(grant, now);
          const backed =
            state !== 'active' ||
            (await this.#runtime.plugin.services.delegation.grantorEligible(grant, blog));
          return {
            ...grant,
            state: backed ? state : 'invalid',
            org: org
              ? {
                  uri: org.uri,
                  name: org.displayName ?? org.handle ?? org.uri,
                  address: org.handle ? `@${org.handle}@${org.host}` : org.uri,
                  url: org.url ?? org.uri,
                }
              : null,
          };
        }),
      ),
    };
  }

  /** Offers a published post to a remote org (Offer{Article}); an editor there decides. */
  async offer(principal: Principal, postId: string, org: string): Promise<PlacementRow> {
    requireSessionPrincipal(principal, 'offering a post');
    const { post } = await this.#postFor(principal, postId, 'approve');
    const entry = await loadPublishedPost(this.#runtime.data, post.id);
    if (!entry) {
      const published = post.publishedRevisionId !== null;
      throw new DomainError(
        'invalid_state',
        published
          ? 'the post has not been delivered to other servers yet'
          : 'publish the post before offering it',
        { reason: published ? 'not_delivered' : 'not_published' },
      );
    }
    const target = await this.#runtime.port().resolveActor(org);
    if (target.type !== 'Group') {
      throw new DomainError('validation', 'that account is not an organization', {
        reason: 'not_a_group',
      });
    }
    const existing = await this.#store.findPlacement(post.id, target.uri);
    if (existing && (existing.status === 'pending' || existing.status === 'accepted')) {
      throw new DomainError('conflict', 'this post is already offered to that organization', {
        reason: 'already_offered',
      });
    }
    const placement = await this.#store.upsertPlacement({
      postId: post.id,
      actorId: entry.actor.id,
      remoteActorId: target.id,
      orgUri: target.uri,
      offeredByUserId: principal.userId,
    });
    const c = this.#runtime.context();
    try {
      await c.sendActivity(
        { identifier: entry.actor.id },
        recipientOf(target),
        buildOffer(
          offerUriOf(c, placement.id),
          c.getActorUri(entry.actor.id),
          articleUri(c, post.id),
          new URL(target.uri),
        ),
        // Sent inline so the author learns right away when the org cannot be reached.
        { immediate: true },
      );
    } catch (error) {
      await this.#store.setPlacementStatus(placement.id, 'withdrawn', ['pending']);
      console.warn('offer delivery failed', target.uri, error);
      throw new DomainError('invalid_state', 'could not reach the organization', {
        reason: 'delivery_failed',
      });
    }
    return placement;
  }

  /** The author takes the offer (or the listing) back: Undo{Offer}. */
  async withdraw(principal: Principal, placementId: string): Promise<void> {
    requireSessionPrincipal(principal, 'withdrawing an offer');
    const placement = await this.#store.getPlacement(placementId);
    if (!placement) throw new DomainError('not_found', 'offer not found');
    await this.#postFor(principal, placement.postId, 'approve');
    if (
      !(await this.#store.setPlacementStatus(placement.id, 'withdrawn', ['pending', 'accepted']))
    ) {
      return;
    }
    const c = this.#runtime.context();
    await c.sendActivity(
      { identifier: placement.actorId },
      recipientOf(placement.org),
      buildUndoOffer(
        c,
        buildOffer(
          offerUriOf(c, placement.id),
          c.getActorUri(placement.actorId),
          articleUri(c, placement.postId),
          new URL(placement.orgUri),
        ),
      ),
    );
  }

  /** Orgs that list (or were offered) the post also get its Update / Delete. */
  async placementRecipients(postId: string, statuses: PlacementRow['status'][]) {
    const placements = await this.#store.listPlacements(postId);
    return placements.filter((p) => statuses.includes(p.status)).map((p) => recipientOf(p.org));
  }

  /** The post left the public: every offer and listing of it is over. */
  async closePlacements(postId: string): Promise<void> {
    for (const placement of await this.#store.listPlacements(postId)) {
      await this.#store.setPlacementStatus(placement.id, 'withdrawn', ['pending', 'accepted']);
    }
  }

  /** Grants a remote org edit access to one post and tells it (Offer{EditGrant}). */
  async grant(principal: Principal, postId: string, input: GrantRequest): Promise<EditGrantRecord> {
    requireSessionPrincipal(principal, 'granting edit access');
    const { post } = await this.#postFor(principal, postId, 'approve');
    const port = this.#runtime.port();
    const org = await port.resolveActor(input.org);
    if (org.type !== 'Group') {
      throw new DomainError('validation', 'that account is not an organization', {
        reason: 'not_a_group',
      });
    }
    if (org.softwareName !== SOFTWARE_NAME) {
      throw new DomainError(
        'validation',
        'delegated editing needs the same software on both sides',
        {
          reason: 'not_same_software',
        },
      );
    }
    const members: string[] = [];
    for (const member of input.allowedMembers ?? []) {
      members.push((await port.resolveActor(member)).uri);
    }
    const { delegation } = this.#runtime.plugin.services;
    const grant = await delegation.createGrant(principal, post.id, {
      granteeActorUri: org.uri,
      operations: input.operations,
      expiresAt: new Date(this.#now().getTime() + input.expiresInDays * DAY_MS),
      allowedMembers: members,
    });
    const c = this.#runtime.context();
    try {
      await c.sendActivity(
        { identifier: post.ownerActorId },
        recipientOf(org),
        this.#grantOffer(grant, post),
        { immediate: true },
      );
    } catch (error) {
      // An org that never heard of the grant cannot use it: take it back.
      await delegation.revokeGrant(principal, grant.id);
      console.warn('grant delivery failed', org.uri, error);
      throw new DomainError('invalid_state', 'could not reach the organization', {
        reason: 'delivery_failed',
      });
    }
    return grant;
  }

  #grantOffer(grant: EditGrantRecord, post: PostRecord): Offer {
    const c = this.#runtime.context();
    return buildOffer(
      grantOfferUriOf(c, grant.id),
      c.getActorUri(post.ownerActorId),
      grantUriOf(c, grant.id),
      new URL(grant.granteeActorUri),
    );
  }

  /** Immediate on this server (the authority); the org is told so its screens follow. */
  async revoke(principal: Principal, grantId: string): Promise<EditGrantRecord> {
    const { delegation } = this.#runtime.plugin.services;
    const grant = await delegation.revokeGrant(principal, grantId);
    const [post, org] = await Promise.all([
      this.#repo.getPost(grant.postId),
      this.#repo.findRemoteActorByUri(grant.granteeActorUri),
    ]);
    if (post && org) {
      const c = this.#runtime.context();
      try {
        await c.sendActivity(
          { identifier: post.ownerActorId },
          recipientOf(org),
          buildUndoOffer(c, this.#grantOffer(grant, post)),
        );
      } catch (error) {
        console.warn('grant revocation notice failed', org.uri, error);
      }
    }
    return grant;
  }

  async grantDocument(grantId: string): Promise<Record<string, unknown> | null> {
    const grant = await this.#runtime.plugin.services.delegation.getGrant(grantId);
    return grant ? buildGrantDocument(this.#runtime.context(), grant) : null;
  }

  /**
   * Authenticates a request to the delegated edit API and looks the signer up in the
   * org's member collection. The org is only asked when the post has a grant for it.
   */
  async verifyDelegation(
    request: Request,
    postId: string,
  ): Promise<{ ok: true; verified: VerifiedDelegation } | { ok: false; reason: SignatureFailure }> {
    const c = this.#runtime.federation.createContext(request, this.#runtime.data);
    const loaders = { documentLoader: c.documentLoader, contextLoader: c.contextLoader };
    // Fedify's loader caches documents; rotated keys and member lists need the live answer.
    const fresh = getDocumentLoader({
      allowPrivateAddress: this.#runtime.allowPrivateAddress,
      userAgent: { software: `maiblog/${PLUGIN_VERSION}` },
    });
    const signature = await verifyDelegatedRequest(request, {
      ...loaders,
      freshDocumentLoader: fresh,
      keyCache: this.#keyCache,
      now: () => this.#now(),
    });
    if (!signature.ok) return signature;
    const grants = await this.#repo.listEditGrantsByPost(postId);
    const known = grants.some((grant) => grant.granteeActorUri === signature.orgActorUri);
    const directory = new MemberDirectory(this.#store, {
      documentLoader: fresh,
      ttlSeconds: async () => (await this.#runtime.plugin.settings()).memberCacheSeconds,
      now: () => this.#now(),
    });
    return {
      ok: true,
      verified: {
        signerActorUri: signature.signerActorUri,
        orgActorUri: signature.orgActorUri,
        signerIsMember: known
          ? await directory.isMember(signature.orgActorUri, signature.signerActorUri)
          : false,
      },
    };
  }

  // ---- org side ----

  /** Actor URIs of an org's members (the collection the author's server checks). */
  async memberUris(orgActorId: string): Promise<string[] | null> {
    const actor = await this.#repo.getActor(orgActorId);
    if (actor?.kind !== 'org') return null;
    const c = this.#runtime.context();
    const members = await this.#repo.listOrgMembers(orgActorId);
    const actors = await Promise.all(members.map((m) => this.#repo.findActorByUserId(m.userId)));
    return actors.flatMap((member) => (member ? [c.getActorUri(member.id).href] : []));
  }

  async submissions(
    principal: Principal,
    blogId: string,
  ): Promise<{ submissions: SubmissionRow[]; canDecide: boolean }> {
    const blog = await this.#repo.getBlog(blogId);
    if (!blog) throw new DomainError('not_found', 'blog not found');
    const access = await requireBlogCapability(this.#repo, blog, principal, 'read_drafts');
    return {
      submissions: await this.#store.listSubmissions(blog.actorId),
      canDecide: access.capabilities.has('approve'),
    };
  }

  async #submissionFor(principal: Principal, id: string): Promise<SubmissionRow> {
    requireSessionPrincipal(principal, 'deciding on a submission');
    const submission = await this.#store.getSubmission(id);
    if (!submission) throw new DomainError('not_found', 'submission not found');
    await this.#orgBlog(principal, submission.orgActorId, 'approve');
    return submission;
  }

  /** Editors and up: accept lists the article on the org (Accept + Announce). */
  async decide(principal: Principal, id: string, accept: boolean): Promise<SubmissionRow> {
    const submission = await this.#submissionFor(principal, id);
    const next: SubmissionStatus = accept ? 'accepted' : 'rejected';
    if (!(await this.#store.setSubmissionStatus(id, next, ['pending'], principal.userId))) {
      throw new DomainError('conflict', 'this submission was already decided', {
        reason: 'already_decided',
      });
    }
    const c = this.#runtime.context();
    if (accept) await sendAcceptance(c, submission);
    else await sendRejection(c, submission);
    const blog = await this.#repo.getBlogByActorId(submission.orgActorId);
    await this.#repo.insertAudit({
      blogId: blog?.id ?? null,
      actorUserId: principal.userId,
      action: accept ? 'syndication.accept' : 'syndication.reject',
      targetType: 'remote_article',
      targetId: submission.id,
      metadata: { objectUri: submission.objectUri, authorUri: submission.authorUri },
    });
    return { ...submission, status: next };
  }

  /** Takes a listed article down again (Undo{Announce}); the author is told. */
  async unlist(principal: Principal, id: string): Promise<void> {
    const submission = await this.#submissionFor(principal, id);
    if (!(await this.#store.setSubmissionStatus(id, 'withdrawn', ['accepted'], principal.userId))) {
      return;
    }
    await sendUnlisting(this.#runtime.context(), submission, { tellAuthor: true });
  }

  async #toArticle(row: SubmissionRow): Promise<SyndicatedArticle> {
    return {
      id: row.id,
      objectUri: row.objectUri,
      url: row.url ?? row.objectUri,
      title: row.title,
      summary: row.summary,
      contentHtml: row.contentHtml,
      publishedAt: row.publishedAt === null ? null : new Date(row.publishedAt),
      updatedAt: row.objectUpdatedAt === null ? null : new Date(row.objectUpdatedAt),
      listedAt: new Date(row.decidedAt ?? row.createdAt),
      author: {
        uri: row.author.uri,
        name: row.author.displayName ?? row.author.handle ?? row.author.host,
        handle: row.author.handle,
        host: row.author.host,
        url: row.author.url ?? row.author.uri,
      },
    };
  }

  async listedArticles(orgActorId: string, limit = 100): Promise<SyndicatedArticle[]> {
    const rows = await this.#store.listSubmissions(orgActorId, { status: 'accepted', limit });
    return Promise.all(rows.map((row) => this.#toArticle(row)));
  }

  async listedArticle(orgActorId: string, id: string): Promise<SyndicatedArticle | null> {
    const row = await this.#store.getSubmission(id);
    if (!row || row.orgActorId !== orgActorId || row.status !== 'accepted') return null;
    return this.#toArticle(row);
  }

  /** Grants the member's orgs received (all of them, or of one blog). */
  async remoteGrants(principal: Principal, blogId?: string): Promise<RemoteGrantView[]> {
    let orgActorIds: string[];
    if (blogId) {
      const blog = await this.#repo.getBlog(blogId);
      if (!blog) throw new DomainError('not_found', 'blog not found');
      await requireBlogCapability(this.#repo, blog, principal, 'read_drafts');
      orgActorIds = [blog.actorId];
    } else {
      orgActorIds = (await this.#repo.listOrgMemberships(principal.userId)).map(
        (membership) => membership.orgActorId,
      );
    }
    const now = this.#now().getTime();
    return (await this.#store.listRemoteGrants(orgActorIds)).map((grant) => ({
      ...grant,
      state: stateOf(grant, now),
    }));
  }

  async remoteGrant(principal: Principal, grantId: string): Promise<RemoteGrantView> {
    const grant = await this.#store.getRemoteGrant(grantId);
    if (!grant) throw new DomainError('not_found', 'grant not found');
    await this.#orgBlog(principal, grant.orgActorId, 'write');
    return { ...grant, state: stateOf(grant, this.#now().getTime()) };
  }

  /**
   * Calls the author's delegated edit API for a member of the org. Browsers and agents
   * hold no actor key, so this server signs with the member's key (design §7.3).
   */
  async remoteCall<T = unknown>(
    principal: Principal,
    grantId: string,
    call: RemoteCall,
  ): Promise<T> {
    const grant = await this.remoteGrant(principal, grantId);
    if (grant.state !== 'active') {
      throw new DomainError('forbidden', `this grant is ${grant.state}`, {
        reason: `grant_${grant.state}`,
      });
    }
    const member = await this.#repo.findActorByUserId(principal.userId);
    if (!member) {
      throw new DomainError('validation', 'create your own blog first: edits are signed as you', {
        reason: 'actor_required',
      });
    }
    // The grant came from another server: its URL is checked again before every call.
    const url = await safeRemoteUrl(grant.apiUrl, grant.grantorUri, call.path, {
      allowPrivate: this.#runtime.allowPrivateAddress,
    });
    const c = this.#runtime.context();
    const request = await signDelegatedRequest(
      c,
      member.id,
      {
        url: url.href,
        method: call.method,
        orgActorUri: c.getActorUri(grant.orgActorId).href,
        ...(call.ifMatch !== undefined && { ifMatch: call.ifMatch }),
        ...(call.body !== undefined && { body: call.body }),
      },
      this.#now(),
    );
    let response: Response;
    try {
      // Redirects are not followed: the signature and the address check are for this URL.
      response = await this.#runtime.fetch(request, { redirect: 'manual' });
    } catch (error) {
      console.warn('delegated call failed', url.href, error);
      throw new DomainError('invalid_state', 'could not reach the remote server', {
        reason: 'delivery_failed',
      });
    }
    if (
      (response.type as string) === 'opaqueredirect' ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new DomainError('invalid_state', 'the remote server answered with a redirect', {
        reason: 'remote_redirect',
        remoteStatus: response.status,
      });
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = remoteFailure(response.status, body);
      if (failure.details?.reason === 'grant_revoked') {
        await this.#store.revokeRemoteGrant(grant.id, this.#now().getTime());
      }
      throw failure;
    }
    if (call.method !== 'GET') {
      const blog = await this.#repo.getBlogByActorId(grant.orgActorId);
      await this.#repo.insertAudit({
        blogId: blog?.id ?? null,
        actorUserId: principal.userId,
        agentClientId: principal.via === 'agent' ? principal.agentClientId : null,
        action: `remote${call.path.replaceAll('/', '.') || '.read'}`,
        targetType: 'remote_grant',
        targetId: grant.id,
        metadata: { grantUri: grant.grantUri, ifMatch: call.ifMatch ?? null },
      });
    }
    return body as T;
  }

  /** The org gives a grant back (Reject of the grant's Offer); admins and owners. */
  async returnGrant(principal: Principal, grantId: string): Promise<void> {
    requireSessionPrincipal(principal, 'returning a grant');
    const grant = await this.#store.getRemoteGrant(grantId);
    if (!grant) throw new DomainError('not_found', 'grant not found');
    await this.#orgBlog(principal, grant.orgActorId, 'manage');
    await this.#store.revokeRemoteGrant(grant.id, this.#now().getTime());
    const grantor = await this.#repo.findRemoteActorByUri(grant.grantorUri);
    if (!grantor) return;
    const c = this.#runtime.context();
    const org = c.getActorUri(grant.orgActorId);
    await c.sendActivity(
      { identifier: grant.orgActorId },
      recipientOf(grantor),
      new Reject({
        id: new URL(`/ap/rejects/${crypto.randomUUID()}`, c.canonicalOrigin),
        actor: org,
        object: buildOffer(
          new URL(grant.offerUri),
          new URL(grant.grantorUri),
          new URL(grant.grantUri),
          org,
        ),
        to: new URL(grant.grantorUri),
      }),
    );
  }
}
