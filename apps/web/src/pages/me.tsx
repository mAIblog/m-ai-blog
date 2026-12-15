import type { RemoteActorView } from '@m-ai-blog/core';
import { sanitizeHtml } from '@m-ai-blog/markdown';
import { requestRedirect } from 'waku/router/server';
import { BlockButton, BlockList, ReportButton } from '../components/site/moderation.tsx';
import { ActionButton, BlogFederationSettings, FollowForm } from '../components/site/my-page.tsx';
import { formatDate } from '../lib/format.ts';
import { getServices, getViewer, requestUrl } from '../lib/site-server.ts';

const AP_API = '/api/plugins/activitypub';

const remoteHandle = (actor: RemoteActorView) =>
  actor.handle ? `@${actor.handle}@${actor.host}` : actor.uri;

function RemoteActor({ actor }: { actor: RemoteActorView }) {
  return (
    <>
      <a href={actor.url} rel="noopener noreferrer nofollow">
        {actor.displayName ?? actor.handle ?? actor.host}
      </a>{' '}
      <span className="muted small">{remoteHandle(actor)}</span>
      {actor.sameSoftware ? (
        <span className="badge badge-active" title="同じソフトウェア (mAIblog) のインスタンス">
          mAIblog
        </span>
      ) : (
        actor.softwareName && <span className="badge">{actor.softwareName}</span>
      )}
    </>
  );
}

export default async function MyPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login?next=%2Fme');
    return null;
  }
  const { follows, context } = getServices();
  const host = requestUrl().host;
  const [following, timeline, blogs, ownActor] = await Promise.all([
    follows.listFollowing(viewer.principal),
    follows.timeline(viewer.principal, { limit: 40 }),
    follows.listFollowers(viewer.principal),
    context.repo.findActorByUserId(viewer.userId),
  ]);
  const federation = follows.federationEnabled;

  return (
    <section className="admin me">
      <title>マイページ</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">マイページ</h1>
      <p className="page-lead">フォローしているブログの新着と、あなたのブログのフォロワー。</p>

      <div className="me-grid">
        <section className="admin-panel me-timeline">
          <h2 className="admin-panel-title">タイムライン</h2>
          {timeline.length === 0 ? (
            <p className="muted">
              まだ記事がありません。ブログをフォローすると新着がここに並びます。
            </p>
          ) : (
            <ol className="timeline">
              {timeline.map((item) => {
                // Remote HTML was sanitized when it arrived; sanitize again right before output.
                const html =
                  item.source === 'remote' && item.contentHtml
                    ? sanitizeHtml(item.contentHtml).html
                    : null;
                const external = item.source === 'remote';
                return (
                  <li key={item.id} className="timeline-item">
                    <p className="timeline-meta muted small">
                      <span>{item.author.name}</span>
                      {item.author.handle && (
                        <span>
                          @{item.author.handle}
                          {item.author.host && `@${item.author.host}`}
                        </span>
                      )}
                      {item.publishedAt && (
                        <time dateTime={item.publishedAt.toISOString()}>
                          {formatDate(item.publishedAt)}
                        </time>
                      )}
                      {item.activityType === 'Update' && <span className="badge">更新</span>}
                      {item.activityType === 'Announce' && <span className="badge">共有</span>}
                      {external && <span className="badge">リモート</span>}
                    </p>
                    <h3 className="timeline-title">
                      {item.url ? (
                        <a
                          href={item.url}
                          {...(external && { rel: 'noopener noreferrer nofollow' })}
                        >
                          {item.title ?? item.url}
                        </a>
                      ) : (
                        (item.title ?? '(無題)')
                      )}
                    </h3>
                    {item.summary && <p className="timeline-summary">{item.summary}</p>}
                    {html && (
                      <details className="timeline-body">
                        <summary>本文を表示</summary>
                        <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
                      </details>
                    )}
                    {item.inboxItemId && (
                      <p className="timeline-actions actions small">
                        <ReportButton
                          target={{ type: 'remote_object', inboxItemId: item.inboxItemId }}
                          subject="この投稿"
                          signedIn
                        />
                        {item.remoteActorId && (
                          <BlockButton
                            remoteActorId={item.remoteActorId}
                            name={
                              item.author.handle
                                ? `@${item.author.handle}@${item.author.host ?? ''}`
                                : item.author.name
                            }
                          />
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <div className="me-side">
          <section className="admin-panel">
            <h2 className="admin-panel-title">フォロー中</h2>
            <FollowForm federation={federation} />
            {following.length === 0 ? (
              <p className="muted">まだ誰もフォローしていません。</p>
            ) : (
              <ul className="follow-list">
                {following.map((entry) => (
                  <li key={entry.id}>
                    <span className="follow-who">
                      {entry.kind === 'local' ? (
                        <>
                          <a href={`/@${entry.blog.handle}`}>{entry.blog.title}</a>{' '}
                          <span className="muted small">@{entry.blog.handle}</span>
                          {entry.blog.actorKind === 'org' && <span className="badge">Org</span>}
                        </>
                      ) : (
                        <RemoteActor actor={entry.actor} />
                      )}
                      {entry.status === 'pending' && <span className="badge">承認待ち</span>}
                    </span>
                    <ActionButton
                      label="解除"
                      url={`/api/follows/${entry.id}`}
                      method="DELETE"
                      confirm="フォローを解除しますか？"
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="admin-panel">
            <h2 className="admin-panel-title">フォロワー</h2>
            {blogs.length === 0 && (
              <p className="muted">
                ブログを作るとフォロワーがここに表示されます。
                <a href="/dashboard">ダッシュボード</a>
              </p>
            )}
            {blogs.map(({ blog, canManage, local, remote }) => (
              <div key={blog.id} className="follower-blog">
                <h3 className="admin-subtitle">
                  <a href={`/@${blog.handle}`}>{blog.title}</a>{' '}
                  <span className="muted small">
                    {federation ? `@${blog.handle}@${host}` : `@${blog.handle}`} ・{' '}
                    {local.length + remote.filter((r) => r.status === 'accepted').length} 人
                  </span>
                </h3>
                {local.length + remote.length === 0 ? (
                  <p className="muted small">まだフォロワーはいません。</p>
                ) : (
                  <ul className="follow-list">
                    {local.map((f) => (
                      <li key={f.followId}>
                        <span className="follow-who">
                          {f.handle ? <a href={`/@${f.handle}`}>{f.name}</a> : f.name}
                          {f.handle && <span className="muted small"> @{f.handle}</span>}
                        </span>
                      </li>
                    ))}
                    {remote.map((f) => (
                      <li key={f.id}>
                        <span className="follow-who">
                          <RemoteActor actor={f.actor} />
                          {f.status === 'pending' && <span className="badge">承認待ち</span>}
                        </span>
                        <span className="actions">
                          <ReportButton
                            target={{ type: 'remote_actor', remoteActorId: f.actor.id }}
                            subject="このアカウント"
                            signedIn
                          />
                          {/* Your own blocks cover your own blog; org blogs use their block list. */}
                          {blog.handle === ownActor?.handle && (
                            <BlockButton remoteActorId={f.actor.id} name={remoteHandle(f.actor)} />
                          )}
                        </span>
                        {canManage && (
                          <span className="actions">
                            {f.status === 'pending' && (
                              <ActionButton
                                label="承認"
                                url={`${AP_API}/followers/${f.id}/approve`}
                                method="POST"
                              />
                            )}
                            <ActionButton
                              label={f.status === 'pending' ? '拒否' : '外す'}
                              url={`${AP_API}/followers/${f.id}`}
                              method="DELETE"
                              confirm="このフォロワーを外しますか？"
                              danger
                            />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {federation && canManage && <BlogFederationSettings blogId={blog.id} />}
              </div>
            ))}
          </section>

          {federation && (
            <section className="admin-panel">
              <h2 className="admin-panel-title">ブロック</h2>
              <BlockList />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
