import type { PostJson } from './types.ts';

/** What the author is told before deleting; there is no undo in the UI. */
export function deletePostWarnings(
  post: Pick<PostJson, 'status' | 'publishedRevisionId' | 'federationState'>,
): string[] {
  const warnings: string[] = [];
  if (post.publishedRevisionId) {
    warnings.push(
      'この記事は公開中です。サイトから消え、配信済みの場合はほかのサーバーにも削除を送ります (相手のサーバーで必ず消えるとは限りません)。',
    );
    // The review page offers unpublishing only until the post is delivered.
    if (post.federationState !== 'delivered') {
      warnings.push(
        'サイトから下げるだけなら、配信前は「レビュー・承認」から非公開に戻すこともできます。',
      );
    }
  }
  if (post.status === 'scheduled') warnings.push('公開予約も取り消されます。');
  warnings.push('削除した記事は元に戻せません。同じ slug も、このブログではもう使えません。');
  return warnings;
}

/** Mirrors the server: published posts need approve rights, drafts only write rights. */
export const canDeletePost = (
  post: Pick<PostJson, 'publishedRevisionId'>,
  canApprove: boolean,
): boolean => canApprove || !post.publishedRevisionId;
