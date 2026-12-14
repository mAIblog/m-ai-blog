import { describe, expect, it } from 'vite-plus/test';
import {
  authorizeDelegatedEdit,
  authorizeWithGrants,
  sameActorUri,
  type DelegatedAction,
  type DelegatedEditRequest,
} from './authorize.ts';
import type { EditGrantRecord } from './repository.ts';

const ORG = 'https://b.example/users/org';
const MEMBER = 'https://b.example/users/bob';
const NOW = new Date('2026-12-15T00:00:00Z');

const grant = (patch: Partial<EditGrantRecord> = {}): EditGrantRecord => ({
  id: 'g1',
  blogId: 'blog',
  postId: 'post',
  granteeActorUri: ORG,
  operations: ['edit'],
  allowedMembers: null,
  expiresAt: new Date(NOW.getTime() + 60_000),
  revokedAt: null,
  createdByUserId: 'alice',
  createdAt: new Date(NOW.getTime() - 60_000),
  ...patch,
});

const request = (patch: Partial<DelegatedEditRequest> = {}): DelegatedEditRequest => ({
  postId: 'post',
  orgActorUri: ORG,
  signerActorUri: MEMBER,
  signerIsMember: true,
  action: 'edit',
  ifMatch: 'rev-1',
  now: NOW,
  ...patch,
});

const reasonOf = (g: EditGrantRecord, r: DelegatedEditRequest) => {
  const decision = authorizeDelegatedEdit(g, r);
  return decision.allowed ? 'allowed' : decision.reason;
};

describe('authorizeDelegatedEdit', () => {
  it('allows a member of the grantee org within the grant', () => {
    expect(authorizeDelegatedEdit(grant(), request())).toEqual({ allowed: true, grantId: 'g1' });
  });

  it('binds the grant to its post and its org', () => {
    expect(reasonOf(grant(), request({ postId: 'other' }))).toBe('grant_mismatch');
    expect(reasonOf(grant(), request({ orgActorUri: 'https://c.example/users/org' }))).toBe(
      'grant_mismatch',
    );
    // Same origin, another org.
    expect(reasonOf(grant(), request({ orgActorUri: 'https://b.example/users/other' }))).toBe(
      'grant_mismatch',
    );
  });

  it('refuses revoked and expired grants', () => {
    expect(reasonOf(grant({ revokedAt: new Date(NOW.getTime() - 1) }), request())).toBe(
      'grant_revoked',
    );
    // Revocation wins even when the grant would still be valid, or is also expired.
    expect(reasonOf(grant({ revokedAt: NOW, expiresAt: new Date(0) }), request())).toBe(
      'grant_revoked',
    );
    expect(reasonOf(grant({ expiresAt: new Date(NOW.getTime() - 1) }), request())).toBe(
      'grant_expired',
    );
    // The expiry instant itself is already outside.
    expect(reasonOf(grant({ expiresAt: NOW }), request())).toBe('grant_expired');
    expect(reasonOf(grant({ expiresAt: new Date(NOW.getTime() + 1) }), request())).toBe('allowed');
  });

  it('requires org membership, then the optional member list', () => {
    expect(reasonOf(grant(), request({ signerIsMember: false }))).toBe('not_org_member');
    const narrowed = grant({ allowedMembers: ['https://b.example/users/carol'] });
    expect(reasonOf(narrowed, request())).toBe('member_not_allowed');
    expect(reasonOf(narrowed, request({ signerActorUri: 'https://b.example/users/carol' }))).toBe(
      'allowed',
    );
    // Being on the list does not replace membership (the member was removed from the org).
    expect(
      reasonOf(
        narrowed,
        request({ signerActorUri: 'https://b.example/users/carol', signerIsMember: false }),
      ),
    ).toBe('not_org_member');
    // An empty list allows nobody.
    expect(reasonOf(grant({ allowedMembers: [] }), request())).toBe('member_not_allowed');
  });

  it('maps every action to the operations that cover it', () => {
    const table: Array<[EditGrantRecord['operations'], Record<DelegatedAction, boolean>]> = [
      [
        ['suggest'],
        { read: true, suggest: true, edit: false, request_review: false, publish: false },
      ],
      [['edit'], { read: true, suggest: true, edit: true, request_review: true, publish: false }],
      [
        ['publish'],
        { read: true, suggest: false, edit: false, request_review: false, publish: true },
      ],
      [
        ['suggest', 'edit', 'publish'],
        { read: true, suggest: true, edit: true, request_review: true, publish: true },
      ],
      [[], { read: false, suggest: false, edit: false, request_review: false, publish: false }],
    ];
    for (const [operations, expected] of table) {
      for (const [action, allowed] of Object.entries(expected) as Array<
        [DelegatedAction, boolean]
      >) {
        expect(
          reasonOf(grant({ operations }), request({ action })),
          `${operations.join('+') || 'none'} -> ${action}`,
        ).toBe(allowed ? 'allowed' : 'operation_not_granted');
      }
    }
  });

  it('requires If-Match for every write, not for reads', () => {
    for (const action of ['suggest', 'edit', 'request_review'] as const) {
      expect(reasonOf(grant(), request({ action, ifMatch: null }))).toBe('precondition_required');
      expect(reasonOf(grant(), request({ action, ifMatch: '' }))).toBe('precondition_required');
    }
    expect(
      reasonOf(grant({ operations: ['publish'] }), request({ action: 'publish', ifMatch: null })),
    ).toBe('precondition_required');
    expect(reasonOf(grant(), request({ action: 'read', ifMatch: null }))).toBe('allowed');
  });

  it('reports the missing operation before the missing precondition', () => {
    expect(
      reasonOf(grant({ operations: ['suggest'] }), request({ action: 'edit', ifMatch: null })),
    ).toBe('operation_not_granted');
  });

  it('compares actor URIs as URLs', () => {
    expect(sameActorUri('https://B.example:443/users/org', ORG)).toBe(true);
    expect(sameActorUri('https://b.example/users/org/', ORG)).toBe(false);
    expect(sameActorUri('http://b.example/users/org', ORG)).toBe(false);
    expect(sameActorUri('not a url', 'not a url')).toBe(true);
    expect(sameActorUri('not a url', ORG)).toBe(false);
    expect(reasonOf(grant({ granteeActorUri: 'HTTPS://B.EXAMPLE/users/org' }), request())).toBe(
      'allowed',
    );
  });
});

describe('authorizeWithGrants', () => {
  it('uses the first grant that allows the request', () => {
    const decision = authorizeWithGrants(
      [
        grant({ id: 'old', revokedAt: NOW }),
        grant({ id: 'narrow', operations: ['suggest'] }),
        grant({ id: 'ok' }),
      ],
      request(),
    );
    expect(decision).toMatchObject({ allowed: true, grantId: 'ok' });
  });

  it('reports the closest denial, and a mismatch when there is no grant', () => {
    expect(authorizeWithGrants([], request())).toEqual({
      allowed: false,
      reason: 'grant_mismatch',
    });
    expect(
      authorizeWithGrants(
        [grant({ id: 'old', revokedAt: NOW }), grant({ id: 'narrow', operations: ['suggest'] })],
        request(),
      ),
    ).toEqual({ allowed: false, reason: 'operation_not_granted' });
  });
});
