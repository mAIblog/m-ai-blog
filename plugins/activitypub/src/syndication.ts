import type { Context, InboxContext } from '@fedify/fedify';
import {
  Accept,
  Announce,
  isActor,
  Offer,
  PUBLIC_COLLECTION,
  Reject,
  Undo,
  type Actor,
  type Object as ApObject,
  type Update,
} from '@fedify/vocab';
import { approversOf, SOFTWARE_NAME, type EditGrantRecord } from '@m-ai-blog/core';
import { contentOf, fetchAnnounced } from './content.ts';
import { DELEGATED_API_PATH, safeRemoteUrl } from './delegation.ts';
import { articleUri, postPageUrl } from './objects.ts';
import { isBlocked, recipientOf, saveRemoteActor } from './remote.ts';
import type { SubmissionContent, SubmissionRow } from './store.ts';
import { repoOf, type ApData } from './types.ts';

// Cross-server org publishing (design §7.1): an author offers an article to a remote org
// (Offer), an editor of the org accepts it (Accept) and the org's Group re-publishes it
// (Announce, FEP-1b12). The article stays canonical on the author's server.

export const OFFER_PATH = '/ap/offers/';
export const GRANT_PATH = '/ap/grants/';
export const GRANT_OFFER_PATH = '/ap/grant-offers/';
export const ANNOUNCE_PATH = '/ap/announces/';
export { DELEGATED_API_PATH };

export const GRANT_TYPE = 'EditGrant';
const GRANT_OPERATIONS = new Set(['suggest', 'edit', 'publish']);

const GRANT_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  {
    mai: 'urn:maiblog:ns#',
    EditGrant: 'mai:EditGrant',
    api: { '@id': 'mai:api', '@type': '@id' },
    operations: 'mai:operations',
    allowedMembers: 'mai:allowedMembers',
    revoked: 'mai:revoked',
  },
];

type Origin = { canonicalOrigin: string };

export const offerUriOf = (c: Origin, placementId: string): URL =>
  new URL(`${OFFER_PATH}${placementId}`, c.canonicalOrigin);
export const grantUriOf = (c: Origin, grantId: string): URL =>
  new URL(`${GRANT_PATH}${grantId}`, c.canonicalOrigin);
export const grantOfferUriOf = (c: Origin, grantId: string): URL =>
  new URL(`${GRANT_OFFER_PATH}${grantId}`, c.canonicalOrigin);
export const announceUriOf = (c: Origin, submissionId: string): URL =>
  new URL(`${ANNOUNCE_PATH}${submissionId}`, c.canonicalOrigin);

/** The id inside one of this instance's own URIs under `prefix`, or null. */
export function localIdOf(c: Origin, uri: URL | null, prefix: string): string | null {
  if (!uri || uri.origin !== c.canonicalOrigin || !uri.pathname.startsWith(prefix)) return null;
  const id = uri.pathname.slice(prefix.length);
  return id && !id.includes('/') ? id : null;
}

const newUri = (c: Origin, kind: string): URL =>
  new URL(`/ap/${kind}/${crypto.randomUUID()}`, c.canonicalOrigin);

// ---- documents ----

/** The public description of an edit grant; the grantee org stores what it says. */
export async function buildGrantDocument(
  c: Context<ApData>,
  grant: EditGrantRecord,
): Promise<Record<string, unknown> | null> {
  const repo = repoOf(c.data);
  const post = await repo.getPost(grant.postId);
  if (!post || post.deletedAt) return null;
  const [actor, head] = await Promise.all([
    repo.getActor(post.ownerActorId),
    post.headRevisionId ? repo.getRevision(post.headRevisionId) : null,
  ]);
  if (!actor) return null;
  return {
    '@context': GRANT_CONTEXT,
    id: grantUriOf(c, grant.id).href,
    type: GRANT_TYPE,
    attributedTo: c.getActorUri(actor.id).href,
    audience: grant.granteeActorUri,
    object: articleUri(c, post.id).href,
    url: postPageUrl(c, actor.handle, post.slug).href,
    name: head?.title ?? null,
    api: new URL(`${DELEGATED_API_PATH}${post.id}`, c.canonicalOrigin).href,
    operations: grant.operations,
    allowedMembers: grant.allowedMembers,
    endTime: grant.expiresAt.toISOString(),
    revoked: grant.revokedAt?.toISOString() ?? null,
  };
}

// ---- activities ----

export const buildOffer = (id: URL, actor: URL, object: URL, org: URL): Offer =>
  new Offer({ id, actor, object, target: org, to: org });

export const buildUndoOffer = (c: Origin, offer: Offer): Undo =>
  new Undo({ id: newUri(c, 'undos'), actor: offer.actorId, object: offer, to: offer.targetId });

function buildAnnounce(c: Context<ApData>, submission: SubmissionRow): Announce {
  const org = c.getActorUri(submission.orgActorId);
  return new Announce({
    id: announceUriOf(c, submission.id),
    actor: org,
    object: new URL(submission.objectUri),
    audience: org,
    to: PUBLIC_COLLECTION,
    ccs: [c.getFollowersUri(submission.orgActorId), new URL(submission.authorUri)],
  });
}

const offerOf = (c: Context<ApData>, submission: SubmissionRow): Offer =>
  buildOffer(
    new URL(submission.offerUri),
    new URL(submission.authorUri),
    new URL(submission.objectUri),
    c.getActorUri(submission.orgActorId),
  );

// ---- org side: decisions on offered articles ----

/** The org lists the article: Accept to the author, Announce to the org's followers. */
export async function sendAcceptance(c: Context<ApData>, submission: SubmissionRow): Promise<void> {
  const org = c.getActorUri(submission.orgActorId);
  const author = recipientOf(submission.author);
  const sender = { identifier: submission.orgActorId };
  await c.sendActivity(
    sender,
    author,
    new Accept({
      id: newUri(c, 'accepts'),
      actor: org,
      object: offerOf(c, submission),
      to: new URL(submission.authorUri),
    }),
  );
  const announce = buildAnnounce(c, submission);
  await c.sendActivity(sender, 'followers', announce, { preferSharedInbox: true });
  // The author's server counts the boost and learns the listing is live.
  await c.sendActivity(sender, author, announce);
}

export async function sendRejection(c: Context<ApData>, submission: SubmissionRow): Promise<void> {
  await c.sendActivity(
    { identifier: submission.orgActorId },
    recipientOf(submission.author),
    new Reject({
      id: newUri(c, 'rejects'),
      actor: c.getActorUri(submission.orgActorId),
      object: offerOf(c, submission),
      to: new URL(submission.authorUri),
    }),
  );
}

/** Takes a listed article down again: Undo{Announce}. */
export async function sendUnlisting(
  c: Context<ApData>,
  submission: SubmissionRow,
  options: { tellAuthor: boolean },
): Promise<void> {
  const sender = { identifier: submission.orgActorId };
  const undo = new Undo({
    id: newUri(c, 'undos'),
    actor: c.getActorUri(submission.orgActorId),
    object: buildAnnounce(c, submission),
    to: PUBLIC_COLLECTION,
    cc: c.getFollowersUri(submission.orgActorId),
  });
  await c.sendActivity(sender, 'followers', undo, { preferSharedInbox: true });
  if (options.tellAuthor) await c.sendActivity(sender, recipientOf(submission.author), undo);
}

const toSubmissionContent = (object: ApObject, objectId: URL): SubmissionContent => ({
  ...contentOf(object, objectId),
  updatedAt: object.updated ? new Date(object.updated.epochMilliseconds) : null,
});

async function notifyOrg(
  data: ApData,
  orgActorId: string,
  kind: string,
  payload: Record<string, unknown>,
  audience: 'approvers' | 'members' = 'approvers',
): Promise<void> {
  try {
    const { services } = data.plugin;
    const repo = services.context.repo;
    const blog = await repo.getBlogByActorId(orgActorId);
    if (!blog) return;
    const userIds =
      audience === 'approvers'
        ? await approversOf(repo, blog)
        : (await repo.listOrgMembers(orgActorId)).map((member) => member.userId);
    await services.notifications.notify({
      userIds,
      kind,
      blogId: blog.id,
      subjectType: 'blog',
      subjectId: blog.id,
      data: { ...payload, blogTitle: blog.title },
    });
  } catch (error) {
    console.error('syndication notification failed', error);
  }
}

const nameOf = (actor: { displayName: string | null; handle: string | null; uri: string }) =>
  actor.displayName ?? actor.handle ?? actor.uri;

const addressOf = (actor: { handle: string | null; host: string; uri: string }) =>
  actor.handle ? `@${actor.handle}@${actor.host}` : actor.uri;

/** The local org an activity is addressed to (`target`, else the first `to`). */
async function localOrgOf(c: Context<ApData>, offer: Offer) {
  for (const uri of [offer.targetId, ...offer.toIds]) {
    const parsed = uri ? c.parseUri(uri) : null;
    if (parsed?.type !== 'actor') continue;
    const actor = await repoOf(c.data).getActor(parsed.identifier);
    if (actor?.kind === 'org') return actor;
  }
  return null;
}

async function storeGrant(
  c: InboxContext<ApData>,
  offer: Offer,
  sender: Actor,
  orgActorId: string,
  doc: Record<string, unknown>,
): Promise<void> {
  if (!offer.id || !offer.actorId || !offer.objectId) return;
  const text = (key: string) => (typeof doc[key] === 'string' ? doc[key] : null);
  // The document speaks for the grant only when it is the offered object, was issued by
  // the offering actor, names this org, and points at an API on its own server.
  if (text('id') !== offer.objectId.href || text('attributedTo') !== offer.actorId.href) return;
  const audience = text('audience');
  if (!audience || audience !== c.getActorUri(orgActorId).href) return;
  const api = text('api');
  const end = Date.parse(text('endTime') ?? '');
  if (!api || !Number.isFinite(end)) return;
  let apiUrl: URL;
  try {
    apiUrl = new URL(api);
  } catch {
    return;
  }
  if (apiUrl.origin !== offer.objectId.origin) return;
  try {
    // Stored only when it could be called later (own origin, API path, public address).
    await safeRemoteUrl(apiUrl.href, offer.actorId.href, '', {
      allowPrivate: c.data.allowPrivateAddress ?? false,
    });
  } catch {
    return;
  }
  const operations = Array.isArray(doc.operations)
    ? doc.operations.filter(
        (op): op is string => typeof op === 'string' && GRANT_OPERATIONS.has(op),
      )
    : [];
  if (operations.length === 0) return;
  // Delegated editing is a feature between instances of this software (design §7.1).
  const remote = await saveRemoteActor(c, sender);
  if (remote.softwareName !== SOFTWARE_NAME) return;
  const pageUrl = text('url');
  const revoked = Date.parse(text('revoked') ?? '');
  const grant = await c.data.store.upsertRemoteGrant({
    grantUri: offer.objectId.href,
    offerUri: offer.id.href,
    orgActorId,
    grantorUri: offer.actorId.href,
    apiUrl: apiUrl.href,
    postUrl: pageUrl && /^https?:\/\//.test(pageUrl) ? pageUrl : null,
    title: text('name')?.slice(0, 300) ?? null,
    operations,
    allowedMembers: Array.isArray(doc.allowedMembers)
      ? doc.allowedMembers.filter((m): m is string => typeof m === 'string')
      : null,
    expiresAt: end,
    revokedAt: Number.isFinite(revoked) ? revoked : null,
  });
  await notifyOrg(
    c.data,
    orgActorId,
    'edit_grant_received',
    {
      grantId: grant.id,
      title: grant.title,
      operations,
      expiresAt: new Date(end).toISOString(),
      grantorName: nameOf(remote),
      grantorHandle: addressOf(remote),
    },
    'members',
  );
}

/** Offer{Article}: a listing request. Offer{EditGrant}: the author delegated editing. */
export async function handleOffer(c: InboxContext<ApData>, offer: Offer): Promise<void> {
  if (!offer.id || !offer.actorId || !offer.objectId) return;
  if (offer.id.origin !== offer.actorId.origin) return;
  // Authors offer what lives on their own server.
  if (offer.objectId.origin !== offer.actorId.origin) return;
  const org = await localOrgOf(c, offer);
  if (!org || (await isBlocked(c.data, offer.actorId, org.id))) return;
  const sender = await offer.getActor(c);
  if (!sender || !isActor(sender) || sender.id?.href !== offer.actorId.href) return;

  let raw: unknown = null;
  try {
    raw = (await c.documentLoader(offer.objectId.href)).document;
  } catch {
    return;
  }
  if ((raw as { type?: unknown } | null)?.type === GRANT_TYPE) {
    await storeGrant(c, offer, sender, org.id, raw as Record<string, unknown>);
    return;
  }
  // What the offer embeds is not trusted: the article is fetched from where it lives.
  const original = await fetchAnnounced(c, offer.objectId);
  if (!original || original.author.href !== offer.actorId.href) return;
  const remote = await saveRemoteActor(c, sender);
  const { submission, pending } = await c.data.store.upsertSubmission({
    orgActorId: org.id,
    remoteActorId: remote.id,
    offerUri: offer.id.href,
    objectUri: offer.objectId.href,
    authorUri: offer.actorId.href,
    content: toSubmissionContent(original.object, offer.objectId),
  });
  if (pending) {
    await notifyOrg(c.data, org.id, 'syndication_request', {
      submissionId: submission.id,
      title: submission.title,
      authorName: nameOf(remote),
      authorHandle: addressOf(remote),
    });
  }
}

/** The author took an offer back: an article leaves the org, a grant is revoked. */
export async function handleUndoOffer(
  c: InboxContext<ApData>,
  actor: URL,
  offer: Offer,
): Promise<void> {
  if (!offer.id) return;
  const { store } = c.data;
  const submission = await store.findSubmissionByOffer(offer.id.href, actor.href);
  if (submission) {
    if (submission.status === 'accepted') {
      await sendUnlisting(c, submission, { tellAuthor: false });
    }
    await store.deleteSubmission(submission.id);
  }
  await store.revokeRemoteGrantByOffer(offer.id.href, actor.href, Date.now());
}

/** The author revised an article: every org copy follows, listed ones tell their followers. */
export async function refreshSubmissions(
  c: InboxContext<ApData>,
  author: URL,
  object: ApObject,
  update: Update,
): Promise<void> {
  if (!object.id) return;
  const { store } = c.data;
  const submissions = await store.listSubmissionsOfObject(object.id.href, author.href);
  if (submissions.length === 0) return;
  const content = toSubmissionContent(object, object.id);
  for (const submission of submissions) {
    await store.updateSubmissionContent(submission.id, content);
    if (submission.status !== 'accepted') continue;
    // FEP-1b12: the group forwards the author's Update to its own followers.
    const org = c.getActorUri(submission.orgActorId);
    await c.sendActivity(
      { identifier: submission.orgActorId },
      'followers',
      new Announce({
        id: new URL(`${announceUriOf(c, submission.id).href}/updates/${Date.now()}`),
        actor: org,
        object: update,
        audience: org,
        to: PUBLIC_COLLECTION,
        cc: c.getFollowersUri(submission.orgActorId),
      }),
      { preferSharedInbox: true },
    );
  }
}

/** The author deleted (or unpublished) an article: the orgs stop listing it. */
export async function removeSubmissions(
  c: InboxContext<ApData>,
  objectUri: string,
  authorUri: string,
): Promise<void> {
  const { store } = c.data;
  for (const submission of await store.listSubmissionsOfObject(objectUri, authorUri)) {
    if (submission.status === 'accepted') {
      await sendUnlisting(c, submission, { tellAuthor: false });
    }
    await store.deleteSubmission(submission.id);
  }
}

// ---- author side: what orgs answered ----

async function notifyOfferer(
  data: ApData,
  postId: string,
  kind: string,
  org: { displayName: string | null; handle: string | null; host: string; uri: string },
): Promise<void> {
  try {
    const { services } = data.plugin;
    const repo = services.context.repo;
    const post = await repo.getPost(postId);
    if (!post) return;
    const blog = await repo.getBlog(post.blogId);
    const head = post.headRevisionId ? await repo.getRevision(post.headRevisionId) : null;
    if (!blog) return;
    const approvers = await approversOf(repo, blog);
    await services.notifications.notify({
      userIds: post.authorUserId ? [post.authorUserId, ...approvers] : approvers,
      kind,
      blogId: blog.id,
      subjectType: 'post',
      subjectId: post.id,
      data: { title: head?.title ?? null, orgName: nameOf(org), orgHandle: addressOf(org) },
    });
  } catch (error) {
    console.error('syndication notification failed', error);
  }
}

/**
 * Accept / Reject of an Offer sent from here. Returns true when the activity was about
 * one of this instance's offers (listing or grant).
 */
export async function handleOfferDecision(
  c: InboxContext<ApData>,
  activity: Accept | Reject,
): Promise<boolean> {
  if (!activity.actorId) return false;
  const { store } = c.data;
  const placementId = localIdOf(c, activity.objectId, OFFER_PATH);
  if (placementId) {
    const placement = await store.getPlacement(placementId);
    if (!placement || placement.orgUri !== activity.actorId.href) return true;
    const accepted = activity instanceof Accept;
    const changed = await store.setPlacementStatus(
      placement.id,
      accepted ? 'accepted' : 'rejected',
      accepted ? ['pending'] : ['pending', 'accepted'],
    );
    if (changed) {
      await notifyOfferer(
        c.data,
        placement.postId,
        accepted ? 'syndication_accepted' : 'syndication_rejected',
        placement.org,
      );
    }
    return true;
  }
  const grantId = localIdOf(c, activity.objectId, GRANT_OFFER_PATH);
  if (grantId) {
    // Only giving a grant back means something; grants need no acceptance.
    if (activity instanceof Reject) {
      await c.data.plugin.services.delegation.revokeGrantAsGrantee(grantId, activity.actorId.href);
    }
    return true;
  }
  return false;
}

/** An org took its boost of a local article back: the listing is over. */
export async function handleUndoAnnounce(
  c: InboxContext<ApData>,
  org: URL,
  announce: Announce,
): Promise<void> {
  const target = announce.objectId ? c.parseUri(announce.objectId) : null;
  if (target?.type !== 'object' || !target.values.id) return;
  const placement = await c.data.store.findPlacement(target.values.id, org.href);
  if (!placement) return;
  if (await c.data.store.setPlacementStatus(placement.id, 'withdrawn', ['accepted'])) {
    await notifyOfferer(c.data, placement.postId, 'syndication_withdrawn', placement.org);
  }
}
