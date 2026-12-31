import { describe, expect, it } from 'vite-plus/test';
import { canDeletePost, deletePostWarnings } from './delete-post.ts';

describe('deleting a post', () => {
  it('always says that it cannot be undone', () => {
    const warnings = deletePostWarnings({
      status: 'draft',
      publishedRevisionId: null,
      federationState: null,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('元に戻せません');
  });

  it('mentions other servers for any post with a public version, even with a newer draft', () => {
    for (const status of ['published', 'draft'] as const) {
      const post = { status, publishedRevisionId: 'r1' };
      const delivered = deletePostWarnings({ ...post, federationState: 'delivered' }).join('');
      expect(delivered).toContain('ほかのサーバーにも削除');
      // Unpublishing is only offered before delivery.
      expect(delivered).not.toContain('非公開に戻す');
      expect(deletePostWarnings({ ...post, federationState: 'pending' }).join('')).toContain(
        '非公開に戻す',
      );
    }
  });

  it('mentions the schedule of a scheduled post', () => {
    const text = deletePostWarnings({
      status: 'scheduled',
      publishedRevisionId: null,
      federationState: null,
    }).join('');
    expect(text).toContain('公開予約も取り消されます');
  });

  it('needs approve rights only when the post is public', () => {
    expect(canDeletePost({ publishedRevisionId: null }, false)).toBe(true);
    expect(canDeletePost({ publishedRevisionId: 'r1' }, false)).toBe(false);
    expect(canDeletePost({ publishedRevisionId: 'r1' }, true)).toBe(true);
  });
});
