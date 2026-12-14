import { formatDate, isoDate } from '../../lib/format.ts';

export interface PostListItem {
  id: string;
  href: string;
  title: string;
  excerpt: string | null;
  publishedAt: Date | null;
  author?: { handle: string; displayName: string };
  /** A remote author (another server): linked as given, with the full address. */
  remoteAuthor?: { name: string; address: string; url: string };
}

export function PostList({ items, empty }: { items: PostListItem[]; empty: string }) {
  if (items.length === 0) return <p className="muted empty">{empty}</p>;
  return (
    <ol className="post-list">
      {items.map((item) => (
        <li key={item.id} className="post-item">
          <article>
            <h2 className="post-item-title">
              <a href={item.href}>{item.title || '(無題)'}</a>
            </h2>
            {item.excerpt && <p className="post-item-excerpt">{item.excerpt}</p>}
            <p className="post-item-meta">
              {item.author && (
                <a className="post-item-author" href={`/@${item.author.handle}`}>
                  {item.author.displayName}
                </a>
              )}
              {item.remoteAuthor && (
                <a
                  className="post-item-author"
                  href={item.remoteAuthor.url}
                  rel="noopener noreferrer"
                >
                  {item.remoteAuthor.name}{' '}
                  <span className="post-item-remote">{item.remoteAuthor.address}</span>
                </a>
              )}
              {item.publishedAt && (
                <time dateTime={isoDate(item.publishedAt)}>{formatDate(item.publishedAt)}</time>
              )}
            </p>
          </article>
        </li>
      ))}
    </ol>
  );
}
