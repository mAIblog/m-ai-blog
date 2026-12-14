import { DomainError, type Principal, type VerifiedDelegation } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, type Harness } from './testing.ts';

const ORG = 'https://b.example/users/org';
const MEMBER = 'https://b.example/users/bob';
const verified: VerifiedDelegation = {
  signerActorUri: MEMBER,
  orgActorUri: ORG,
  signerIsMember: true,
};

let h: Harness;
let owner: Principal;
let editor: Principal;
let blogId: string;
let postId: string;
let head: string;
let grantId: string;

const reasonOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof DomainError)) throw new Error(`expected a refusal, got ${String(error)}`);
  return `${error.code}:${String(error.details?.reason)}`;
};
const count = (table: string) =>
  (h.database.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const edit = () =>
  h.services.delegation.updateDraft(verified, postId, { ifMatch: head, title: 'By the org' });
const publish = () => h.services.delegation.publish(verified, postId, { ifMatch: head });
const DENIED = 'forbidden:grantor_lacks_permission';

beforeEach(async () => {
  h = createHarness();
  owner = h.addUser('owner');
  editor = h.addUser('editor');
  const org = await h.services.blogs.createOrgBlog(owner, {
    handle: 'team',
    displayName: 'Team',
    title: 'Team blog',
  });
  blogId = org.blog.id;
  await h.services.blogs.addOrgMember(owner, blogId, { userId: editor.userId, role: 'editor' });
  const draft = await h.services.posts.createDraft(owner, {
    blogId,
    slug: 'hello',
    title: 'Hello',
    bodyMd: 'first version\n',
  });
  postId = draft.post.id;
  head = draft.revision.id;
  const grant = await h.services.delegation.createGrant(editor, postId, {
    granteeActorUri: ORG,
    operations: ['suggest', 'edit', 'publish'],
    expiresAt: new Date(h.clock.now().getTime() + 86_400_000),
  });
  grantId = grant.id;
});

afterEach(() => h.database.close());

describe('a grant counts only while its creator keeps the rights', () => {
  const expectAllRefused = async () => {
    const before = { revisions: count('revisions'), approvals: count('approvals') };
    expect(await reasonOf(h.services.delegation.getPost(verified, postId))).toBe(DENIED);
    expect(await reasonOf(edit())).toBe(DENIED);
    expect(
      await reasonOf(
        h.services.delegation.suggest(verified, postId, {
          ifMatch: head,
          items: [{ anchorText: 'first', body: 'x' }] as never,
        }),
      ),
    ).toBe(DENIED);
    expect(
      await reasonOf(h.services.delegation.requestReview(verified, postId, { ifMatch: head })),
    ).toBe(DENIED);
    expect(await reasonOf(publish())).toBe(DENIED);
    expect(count('revisions')).toBe(before.revisions);
    expect(count('approvals')).toBe(before.approvals);
    const post = await h.services.posts.getPost(owner, postId);
    expect(post.post.status).toBe('draft');
    expect(post.post.headRevisionId).toBe(head);
    const grant = (await h.services.delegation.getGrant(grantId))!;
    expect(await h.services.delegation.grantorEligible(grant)).toBe(false);
  };

  it('works while the creator is an editor', async () => {
    const grant = (await h.services.delegation.getGrant(grantId))!;
    expect(await h.services.delegation.grantorEligible(grant)).toBe(true);
    const saved = await edit();
    head = saved.revision.id;
    const result = await publish();
    expect(result.post.status).toBe('scheduled');
  });

  it('refuses everything once the creator is demoted below approve', async () => {
    await h.services.orgs.changeRole(owner, blogId, editor.userId, 'author');
    await expectAllRefused();
    const denied = h.database.sqlite
      .prepare("SELECT metadata FROM audit_log WHERE action = 'delegation.denied'")
      .all() as Array<{ metadata: string }>;
    expect(denied.length).toBe(5);
    expect(denied.every((row) => row.metadata.includes('grantor_lacks_permission'))).toBe(true);

    // The check is made on every request: the rights coming back revives the grant.
    await h.services.orgs.changeRole(owner, blogId, editor.userId, 'editor');
    expect((await edit()).created).toBe(true);
  });

  it('refuses once the creator leaves or is removed', async () => {
    await h.services.orgs.removeMember(owner, blogId, editor.userId);
    await expectAllRefused();
  });

  it('refuses once the creator is suspended', async () => {
    h.database.sqlite
      .prepare("UPDATE users SET status = 'suspended' WHERE id = ?")
      .run(editor.userId);
    await expectAllRefused();
  });

  it('falls back to another grant whose creator still has the rights', async () => {
    await h.services.orgs.changeRole(owner, blogId, editor.userId, 'author');
    await h.services.delegation.createGrant(owner, postId, {
      granteeActorUri: ORG,
      operations: ['edit'],
      expiresAt: new Date(h.clock.now().getTime() + 86_400_000),
    });
    const { delegate } = await h.services.delegation.authorize(verified, {
      postId,
      action: 'edit',
      ifMatch: head,
    });
    expect(delegate.grantedByUserId).toBe(owner.userId);
    // The owner's grant does not include publishing; the editor's no longer counts.
    expect(await reasonOf(publish())).toBe(DENIED);
  });

  it('checks again where the approval is written', async () => {
    const { delegate } = await h.services.delegation.authorize(verified, {
      postId,
      action: 'publish',
      ifMatch: head,
    });
    await h.services.orgs.changeRole(owner, blogId, editor.userId, 'author');
    expect(
      await reasonOf(h.services.posts.delegatedPublish(delegate, postId, { revisionId: head })),
    ).toBe(DENIED);
    expect(count('approvals')).toBe(0);
  });
});
