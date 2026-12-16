import { asciiLower, type SearchResultItem } from '@m-ai-blog/core';
import type { ReactNode } from 'react';
import { formatDate, isoDate } from '../../lib/format.ts';

/** Wraps each occurrence of a search word in <mark> (ASCII case-insensitive, like the search). */
export function highlight(text: string, terms: string[]): ReactNode[] {
  const lower = asciiLower(text);
  const needles = terms.map(asciiLower).filter((t) => t !== '');
  const out: ReactNode[] = [];
  let i = 0;
  let plain = '';
  while (i < text.length) {
    const hit = needles
      .filter((t) => lower.startsWith(t, i))
      .reduce((a, b) => (b.length > a.length ? b : a), '');
    if (hit) {
      if (plain) out.push(plain);
      plain = '';
      out.push(<mark key={i}>{text.slice(i, i + hit.length)}</mark>);
      i += hit.length;
    } else {
      plain += text[i];
      i += 1;
    }
  }
  if (plain) out.push(plain);
  return out;
}

export function SearchResults({ items, terms }: { items: SearchResultItem[]; terms: string[] }) {
  return (
    <ol className="post-list search-results">
      {items.map((item) => (
        <li key={item.postId} className="post-item">
          <article>
            <h2 className="post-item-title">
              <a href={`/@${item.author.handle}/${encodeURIComponent(item.slug)}`}>
                {item.title ? highlight(item.title, terms) : '(無題)'}
              </a>
            </h2>
            {(item.snippet ?? item.excerpt) && (
              <p className="post-item-excerpt">
                {highlight(item.snippet ?? item.excerpt ?? '', terms)}
              </p>
            )}
            <p className="post-item-meta">
              <a className="post-item-author" href={`/@${item.author.handle}`}>
                {item.author.displayName}
              </a>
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
