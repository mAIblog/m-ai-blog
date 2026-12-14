import type { EditGrantOperation, Id } from '../domain.ts';

/** A per-post, time-limited delegation to a remote org (design §7.2 option C). */
export interface EditGrantRecord {
  id: Id;
  blogId: Id;
  postId: Id;
  /** Actor URI of the remote org (a Group). */
  granteeActorUri: string;
  operations: EditGrantOperation[];
  /** Actor URIs of the org members that may use the grant; null: any member. */
  allowedMembers: string[] | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdByUserId: Id | null;
  createdAt: Date;
}

export type NewEditGrant = Omit<EditGrantRecord, 'id' | 'createdAt' | 'revokedAt'>;

export interface EditGrantRepository {
  insertEditGrant(input: NewEditGrant): Promise<EditGrantRecord>;
  getEditGrant(id: Id): Promise<EditGrantRecord | null>;
  /** Newest first, revoked and expired ones included. */
  listEditGrantsByPost(postId: Id): Promise<EditGrantRecord[]>;
  /** Sets revokedAt once; null when the grant does not exist or was already revoked. */
  revokeEditGrant(id: Id, at: Date): Promise<EditGrantRecord | null>;
}
