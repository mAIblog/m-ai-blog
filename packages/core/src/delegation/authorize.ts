import type { EditGrantOperation, Id } from '../domain.ts';
import type { EditGrantRecord } from './repository.ts';

/** What a remote member asks to do with a post. */
export type DelegatedAction = 'read' | 'suggest' | 'edit' | 'request_review' | 'publish';

export interface DelegatedEditRequest {
  postId: Id;
  /** Org actor the signer acts for. */
  orgActorUri: string;
  /** Actor that owns the key of the verified HTTP Signature. */
  signerActorUri: string;
  /** Whether the org's member collection lists the signer. */
  signerIsMember: boolean;
  action: DelegatedAction;
  /** Revision named by If-Match; every write needs one (design §7.3). */
  ifMatch: string | null;
  now: Date;
}

export type DelegationDenyReason =
  | 'grant_mismatch'
  | 'grant_revoked'
  | 'grant_expired'
  | 'not_org_member'
  | 'member_not_allowed'
  | 'operation_not_granted'
  | 'precondition_required'
  | 'grantor_lacks_permission';

export type DelegationDecision =
  | { allowed: true; grantId: Id }
  | { allowed: false; reason: DelegationDenyReason };

/** Grant operations that cover an action; reading needs any operation. */
const COVERED_BY: Record<DelegatedAction, readonly EditGrantOperation[]> = {
  read: ['suggest', 'edit', 'publish'],
  suggest: ['suggest', 'edit'],
  edit: ['edit'],
  request_review: ['edit'],
  publish: ['publish'],
};

/** Actor URIs are compared as URLs (case of scheme / host, default ports). */
export function sameActorUri(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

const deny = (reason: DelegationDenyReason): DelegationDecision => ({ allowed: false, reason });

/**
 * Decides whether one grant authorizes one delegated request. Pure: signature
 * verification and the membership lookup happen before, and their results are inputs.
 */
export function authorizeDelegatedEdit(
  grant: EditGrantRecord,
  request: DelegatedEditRequest,
): DelegationDecision {
  if (grant.postId !== request.postId) return deny('grant_mismatch');
  if (!sameActorUri(grant.granteeActorUri, request.orgActorUri)) return deny('grant_mismatch');
  if (grant.revokedAt !== null) return deny('grant_revoked');
  if (grant.expiresAt.getTime() <= request.now.getTime()) return deny('grant_expired');
  if (!request.signerIsMember) return deny('not_org_member');
  if (
    grant.allowedMembers !== null &&
    !grant.allowedMembers.some((member) => sameActorUri(member, request.signerActorUri))
  ) {
    return deny('member_not_allowed');
  }
  if (!COVERED_BY[request.action].some((operation) => grant.operations.includes(operation))) {
    return deny('operation_not_granted');
  }
  if (request.action !== 'read' && !request.ifMatch) return deny('precondition_required');
  return { allowed: true, grantId: grant.id };
}

const DENY_ORDER: DelegationDenyReason[] = [
  'grant_mismatch',
  'grant_revoked',
  'grant_expired',
  'not_org_member',
  'member_not_allowed',
  'operation_not_granted',
  'precondition_required',
  'grantor_lacks_permission',
];

/**
 * Checks every grant of the post: the first one that allows the request wins; otherwise
 * the denial that came closest (the latest check reached) is reported.
 */
export function authorizeWithGrants(
  grants: readonly EditGrantRecord[],
  request: DelegatedEditRequest,
): DelegationDecision & { grant?: EditGrantRecord } {
  let best: DelegationDenyReason = 'grant_mismatch';
  for (const grant of grants) {
    const decision = authorizeDelegatedEdit(grant, request);
    if (decision.allowed) return { ...decision, grant };
    if (DENY_ORDER.indexOf(decision.reason) > DENY_ORDER.indexOf(best)) best = decision.reason;
  }
  return deny(best);
}
