import { api } from './api.ts';

// Client side of the ActivityPub plugin's syndication API (org listing + delegated editing).

export const AP_API = '/api/plugins/activitypub';

export type GrantOperation = 'suggest' | 'edit' | 'publish';
export type GrantState = 'active' | 'expired' | 'revoked' | 'invalid';

export const OPERATION_LABELS: Record<GrantOperation, string> = {
  suggest: '提案',
  edit: '編集',
  publish: '公開',
};

export const GRANT_STATE_LABELS: Record<GrantState, string> = {
  active: '有効',
  expired: '期限切れ',
  revoked: '取り消し済み',
  invalid: '無効 (付与者の権限なし)',
};

interface RemoteActorJson {
  uri: string;
  handle: string | null;
  host: string;
  displayName: string | null;
  url: string | null;
}

export const actorName = (actor: RemoteActorJson) =>
  actor.displayName ?? actor.handle ?? actor.host;
export const actorAddress = (actor: RemoteActorJson) =>
  actor.handle ? `@${actor.handle}@${actor.host}` : actor.uri;

export type PlacementStatus = 'pending' | 'accepted' | 'rejected' | 'withdrawn';

export const PLACEMENT_LABELS: Record<PlacementStatus, string> = {
  pending: '承認待ち',
  accepted: '掲載中',
  rejected: '見送り',
  withdrawn: '取り下げ',
};

export interface PlacementJson {
  id: string;
  postId: string;
  status: PlacementStatus;
  orgUri: string;
  org: RemoteActorJson;
  updatedAt: number;
}

export interface GrantJson {
  id: string;
  granteeActorUri: string;
  operations: GrantOperation[];
  allowedMembers: string[] | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  state: GrantState;
  org: { uri: string; name: string; address: string; url: string } | null;
}

export interface SyndicationOverview {
  published: boolean;
  placements: PlacementJson[];
  grants: GrantJson[];
}

export interface SubmissionJson {
  id: string;
  status: PlacementStatus;
  objectUri: string;
  url: string | null;
  title: string | null;
  summary: string | null;
  author: RemoteActorJson;
  createdAt: number;
  decidedAt: number | null;
}

export interface RemoteGrantJson {
  id: string;
  orgActorId: string;
  grantorUri: string;
  postUrl: string | null;
  title: string | null;
  operations: GrantOperation[];
  expiresAt: number;
  state: GrantState;
}

export interface RemotePostJson {
  post: {
    id: string;
    status: string;
    headRevisionId: string | null;
    publishedRevisionId: string | null;
    url: string | null;
  };
  revision: { id: string; number: number; title: string; bodyMd: string };
  grant: { operations: GrantOperation[]; expiresAt: string };
}

const REASONS: Record<string, string> = {
  not_a_group: 'そのアカウントは Org (グループ) ではありません。',
  not_same_software: '編集の委任は、相手のサーバーも mAIblog のときだけ使えます。',
  not_published: '掲載を申請できるのは公開済みの記事だけです。',
  already_offered: 'この Org にはすでに申請しています。',
  actor_not_found: 'そのアカウントが見つかりません。',
  local_actor: 'このサーバーの Org です。ほかのサーバーの Org を指定してください。',
  delivery_failed: '相手のサーバーに届きませんでした。時間をおいて試してください。',
  federation_disabled: 'このサーバーでは連合 (ActivityPub) が無効です。',
  already_decided: 'この申請はすでに処理されています。',
  actor_required:
    '委任された編集はあなた自身の名前で署名されます。先に個人ブログを作成してください。',
  grant_revoked: 'この委任は取り消されました。',
  grant_expired: 'この委任は期限が切れています。',
  grantor_lacks_permission:
    'この委任を付与した人が権限を失ったため、いまは使えません。相手のブログの編集者に付与し直してもらってください。',
  not_org_member: '相手のサーバーが、あなたを Org のメンバーとして確認できませんでした。',
  member_not_allowed: 'この委任は一部のメンバーに限られています。',
  operation_not_granted: 'この操作は委任されていません。',
  stale_base: 'ほかの人が先に更新しました。読み込み直してからやり直してください。',
  remote_unauthorized: '相手のサーバーが署名を確認できませんでした。',
  remote_address_refused: '委任の接続先が正しくないため、接続しませんでした。',
  remote_redirect: '相手のサーバーが想定外の応答を返しました。',
};

/** A message for the reader, from the reason code of a failed call. */
export function federationError(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (typeof reason === 'string' && REASONS[reason]) return REASONS[reason];
  if ((error as { status?: number } | null)?.status === 409) return REASONS.stale_base!;
  return error instanceof Error ? error.message : String(error);
}

export const ap = <T>(path: string, init?: Parameters<typeof api>[1]) =>
  api<T>(`${AP_API}${path}`, init);
