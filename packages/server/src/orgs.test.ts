import { DomainError, type OrgRole, type Principal } from '@m-ai-blog/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createHarness, type Harness } from './testing.ts';

let h: Harness;
let owner: Principal;
let blogId: string;

const ROLES: OrgRole[] = ['owner', 'admin', 'editor', 'author'];
const as = (userId: string): Principal => ({ via: 'session', userId });

beforeEach(async () => {
  h = createHarness();
  owner = h.addUser('owner');
  const org = await h.services.blogs.createOrgBlog(owner, {
    handle: 'team',
    displayName: 'Team',
    title: 'Team blog',
  });
  blogId = org.blog.id;
  for (const role of ROLES.slice(1)) {
    h.addUser(role);
    await h.services.blogs.addOrgMember(owner, blogId, { userId: role, role });
  }
  h.addUser('outsider');
});

afterEach(() => h.database.close());

const outcome = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
};

/** Adds a fresh member with the given role and returns its id. */
async function member(role: OrgRole): Promise<string> {
  const id = `m-${role}-${crypto.randomUUID().slice(0, 6)}`;
  h.addUser(id);
  await h.services.blogs.addOrgMember(owner, blogId, { userId: id, role });
  return id;
}

describe('org permission matrix', () => {
  type Op = (actor: Principal) => Promise<unknown>;
  const ops: Record<string, Op> = {
    view: (p) => h.services.orgs.get(p, blogId),
    rename: (p) => h.services.orgs.update(p, blogId, { displayName: 'Renamed' }),
    changeHandle: (p) =>
      h.services.orgs.update(p, blogId, {
        handle: `t${crypto.randomUUID().slice(0, 8).replaceAll('-', '')}`,
      }),
    inviteAuthor: async (p) => {
      const id = `inv-${crypto.randomUUID().slice(0, 6)}`;
      h.addUser(id);
      return h.services.orgs.invite(p, blogId, { userId: id, role: 'author' });
    },
    inviteAdmin: async (p) => {
      const id = `inv-${crypto.randomUUID().slice(0, 6)}`;
      h.addUser(id);
      return h.services.orgs.invite(p, blogId, { userId: id, role: 'admin' });
    },
    inviteOwner: async (p) => {
      const id = `inv-${crypto.randomUUID().slice(0, 6)}`;
      h.addUser(id);
      return h.services.orgs.invite(p, blogId, { userId: id, role: 'owner' });
    },
    promoteAuthor: async (p) =>
      h.services.orgs.changeRole(p, blogId, await member('author'), 'editor'),
    demoteAdmin: async (p) =>
      h.services.orgs.changeRole(p, blogId, await member('admin'), 'editor'),
    removeAuthor: async (p) => h.services.orgs.removeMember(p, blogId, await member('author')),
    removeAdmin: async (p) => h.services.orgs.removeMember(p, blogId, await member('admin')),
    revokeInvitation: async (p) => {
      h.addUser('pending-invitee');
      const { invitation } = await h.services.orgs.invite(owner, blogId, {
        userId: 'pending-invitee',
        role: 'author',
      });
      return h.services.orgs.revokeInvitation(p, blogId, invitation.id);
    },
  };

  // owner, admin, editor, author, outsider
  const expected: Record<string, [string, string, string, string, string]> = {
    view: ['ok', 'ok', 'ok', 'ok', 'not_found'],
    rename: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
    changeHandle: ['ok', 'forbidden', 'forbidden', 'forbidden', 'not_found'],
    inviteAuthor: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
    inviteAdmin: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
    inviteOwner: ['ok', 'forbidden', 'forbidden', 'forbidden', 'not_found'],
    promoteAuthor: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
    demoteAdmin: ['ok', 'forbidden', 'forbidden', 'forbidden', 'not_found'],
    removeAuthor: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
    removeAdmin: ['ok', 'forbidden', 'forbidden', 'forbidden', 'not_found'],
    revokeInvitation: ['ok', 'ok', 'forbidden', 'forbidden', 'not_found'],
  };

  for (const [name, op] of Object.entries(ops)) {
    it(name, async () => {
      const actors = ['owner', 'admin', 'editor', 'author', 'outsider'];
      const results: string[] = [];
      for (const actor of actors) {
        // revokeInvitation creates the same invitee each time; reset between actors.
        h.database.sqlite.exec(
          "DELETE FROM org_invitations; DELETE FROM users WHERE id = 'pending-invitee'",
        );
        results.push(await outcome(op(as(actor))));
      }
      expect(results).toEqual(expected[name]);
    });
  }

  it('rejects agent tokens for every mutation', async () => {
    const agent = h.agent('owner');
    expect(await outcome(h.services.orgs.update(agent, blogId, { displayName: 'X' }))).toBe(
      'forbidden',
    );
    expect(
      await outcome(h.services.orgs.invite(agent, blogId, { email: 'a@x.test', role: 'author' })),
    ).toBe('forbidden');
    expect(await outcome(h.services.orgs.leave(agent, blogId))).toBe('forbidden');
  });
});

describe('org membership', () => {
  it('keeps at least one owner', async () => {
    expect(await outcome(h.services.orgs.leave(owner, blogId))).toBe('invalid_state');
    expect(await outcome(h.services.orgs.changeRole(owner, blogId, 'owner', 'admin'))).toBe(
      'invalid_state',
    );
    await h.services.orgs.changeRole(owner, blogId, 'admin', 'owner');
    await h.services.orgs.changeRole(owner, blogId, 'owner', 'editor');
    expect((await h.services.orgs.get(as('admin'), blogId)).myRole).toBe('owner');
  });

  it('keeps an owner when two owners step down or leave at once', async () => {
    await h.services.orgs.changeRole(owner, blogId, 'admin', 'owner');
    const results = await Promise.allSettled([
      h.services.orgs.changeRole(owner, blogId, 'owner', 'editor'),
      h.services.orgs.leave(as('admin'), blogId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.reason).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'last_owner' },
    });
    const { actorId } = (await h.services.context.repo.getBlog(blogId))!;
    expect(await h.services.context.repo.countOrgOwners(actorId)).toBe(1);
  });

  it('lets members step down and leave, not promote themselves', async () => {
    expect(await outcome(h.services.orgs.changeRole(as('editor'), blogId, 'editor', 'admin'))).toBe(
      'forbidden',
    );
    await h.services.orgs.changeRole(as('editor'), blogId, 'editor', 'author');
    await h.services.orgs.leave(as('author'), blogId);
    const members = (await h.services.orgs.get(owner, blogId)).members.map((m) => m.userId);
    expect(members).not.toContain('author');
    expect(await outcome(h.services.orgs.get(as('author'), blogId))).toBe('not_found');
  });

  it('updates profile, avatar validation and author display', async () => {
    const settings = await h.services.orgs.update(owner, blogId, {
      displayName: ' New name ',
      summary: 'About us',
      showPostAuthor: false,
    });
    expect(settings).toMatchObject({
      displayName: 'New name',
      summary: 'About us',
      showPostAuthor: false,
    });
    expect(await outcome(h.services.orgs.update(owner, blogId, { avatarAssetId: 'nope' }))).toBe(
      'validation',
    );
    expect(await outcome(h.services.orgs.update(owner, blogId, { handle: 'bad handle' }))).toBe(
      'validation',
    );
    h.addUser('solo');
    await h.services.blogs.createUserBlog(as('solo'), {
      handle: 'taken',
      displayName: 'S',
      title: 'S',
    });
    expect(await outcome(h.services.orgs.update(owner, blogId, { handle: 'TAKEN' }))).toBe(
      'conflict',
    );
  });

  it('shows the writing member on public org posts unless disabled', async () => {
    await h.services.blogs.createUserBlog(as('author'), {
      handle: 'writer',
      displayName: 'Writer W',
      title: 'W',
    });
    const { post, revision } = await h.services.posts.createDraft(as('author'), {
      blogId,
      slug: 'hello',
      title: 'Hello',
      bodyMd: 'x',
    });
    await h.services.posts.requestReview(as('author'), post.id, { revisionId: revision.id });
    await h.services.posts.approve(owner, post.id, { revisionId: revision.id });
    h.clock.advanceMinutes(10);
    await h.services.posts.executeFederate({ postId: post.id });
    expect((await h.services.public.getPost('team', 'hello')).writer).toEqual({
      name: 'Writer W',
      handle: 'writer',
    });
    await h.services.orgs.update(owner, blogId, { showPostAuthor: false });
    expect((await h.services.public.getPost('team', 'hello')).writer).toBeNull();
  });
});

describe('org invitations', () => {
  it('requires the invitee to accept and notifies both sides', async () => {
    h.addUser('bob');
    const { invitation, signupPath } = await h.services.orgs.invite(as('admin'), blogId, {
      email: 'BOB@example.test',
      role: 'editor',
    });
    expect(signupPath).toBeNull();
    expect(
      await h.services.context.repo.getOrgRole(
        (await h.services.orgs.get(owner, blogId)).org.actorId,
        'bob',
      ),
    ).toBeNull();
    const inbox = await h.services.notifications.list(as('bob'));
    expect(inbox.items[0]).toMatchObject({ kind: 'org_invitation', subjectId: invitation.id });
    expect(
      await outcome(h.services.orgs.invite(owner, blogId, { userId: 'bob', role: 'author' })),
    ).toBe('conflict');
    // Only the invitee can answer.
    expect(await outcome(h.services.orgs.respond(as('outsider'), invitation.id, true))).toBe(
      'not_found',
    );
    const mine = await h.services.orgs.listMyInvitations(as('bob'));
    expect(mine).toMatchObject([{ org: { handle: 'team', blogId } }]);
    expect(await h.services.orgs.respond(as('bob'), invitation.id, true)).toEqual({
      status: 'accepted',
      blogId,
    });
    expect((await h.services.orgs.get(as('bob'), blogId)).myRole).toBe('editor');
    expect((await h.services.notifications.list(as('admin'))).items[0]?.kind).toBe(
      'org_invitation_accepted',
    );
    expect(await outcome(h.services.orgs.respond(as('bob'), invitation.id, true))).toBe(
      'invalid_state',
    );
    expect(
      await outcome(h.services.orgs.invite(owner, blogId, { userId: 'bob', role: 'author' })),
    ).toBe('conflict');
  });

  it('declines and expires', async () => {
    h.addUser('carol');
    const first = await h.services.orgs.invite(owner, blogId, { userId: 'carol', role: 'author' });
    await h.services.orgs.respond(as('carol'), first.invitation.id, false);
    expect(await h.services.orgs.listMyInvitations(as('carol'))).toEqual([]);
    const second = await h.services.orgs.invite(owner, blogId, { userId: 'carol', role: 'author' });
    h.clock.advanceMinutes(15 * 24 * 60);
    expect(await outcome(h.services.orgs.respond(as('carol'), second.invitation.id, true))).toBe(
      'gone',
    );
  });

  it('binds an unregistered invitation only through its sign-up token', async () => {
    await h.services.context.repo.claimBootstrap();
    await h.services.context.repo.updateInstanceSettings({ registrationMode: 'invite' });
    const { invitation, signupPath } = await h.services.orgs.invite(owner, blogId, {
      email: 'new@example.test',
      role: 'author',
    });
    const token = signupPath!.split('invite=')[1]!;

    // Someone signing up with the same (unverified) address but without the token gets nothing.
    await h.services.context.repo.updateInstanceSettings({ registrationMode: 'open' });
    h.addUser('squatter');
    await h.services.registration.onUserCreated({
      id: 'squatter',
      email: 'new@example.test',
      name: 'S',
      status: 'active',
      inviteId: null,
    });
    expect(await h.services.orgs.listMyInvitations(as('squatter'))).toEqual([]);

    await h.services.context.repo.updateInstanceSettings({ registrationMode: 'invite' });
    const admission = await h.services.registration.admit({
      email: 'new@example.test',
      inviteToken: token,
    });
    expect(admission).toMatchObject({ allow: true, role: 'member', status: 'active' });
    h.addUser('newbie');
    await h.services.registration.onUserCreated({
      id: 'newbie',
      email: 'new@example.test',
      name: 'N',
      status: 'active',
      inviteId: admission.allow ? admission.inviteId! : null,
    });
    const mine = await h.services.orgs.listMyInvitations(as('newbie'));
    expect(mine.map((m) => m.invitation.id)).toEqual([invitation.id]);
    expect((await h.services.notifications.list(as('newbie'))).items[0]?.kind).toBe(
      'org_invitation',
    );
  });

  it('revoking an email invitation also revokes its sign-up invite', async () => {
    const { invitation, signupPath } = await h.services.orgs.invite(owner, blogId, {
      email: 'later@example.test',
      role: 'author',
    });
    await h.services.orgs.revokeInvitation(owner, blogId, invitation.id);
    const token = signupPath!.split('invite=')[1]!;
    expect(await h.services.registration.inspectInvite(token)).toMatchObject({
      valid: false,
      reason: 'revoked',
    });
  });
});
