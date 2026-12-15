import { parseFrontmatter } from '@m-ai-blog/markdown';
import type { ImportWarning, RepoFiles, SourceArticle } from '../types.ts';

// zenn-cli repositories: articles/<slug>.md with Zenn frontmatter, images/ and books/ (unsupported).

const ARTICLE_RE = /^articles\/([^/]+)\.md$/;
const BOOK_RE = /^books\/([^/]+)\//;
const IMAGE_RE = /^images\/.+\.(png|jpe?g|gif|webp|avif|svg)$/i;

/** Entries of a zenn-cli repository the importer reads. */
export const wantedRepoPath = (path: string): boolean =>
  ARTICLE_RE.test(path) || IMAGE_RE.test(path) || /^books\/[^/]+\/config\.ya?ml$/.test(path);

/** Paths that make a repository look like zenn-cli's (for a friendlier error). */
export const isRepoImage = (path: string): boolean => IMAGE_RE.test(path);

const decoder = new TextDecoder();

/**
 * "YYYY-MM-DD hh:mm" (zenn-cli, Japan time) or any ISO 8601 date to ISO 8601; null when unreadable.
 */
export function parseZennDate(value: string): string | null {
  const trimmed = value.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  const iso = local
    ? `${local[1]}-${local[2]}-${local[3]}T${local[4] ?? '00'}:${local[5] ?? '00'}:${local[6] ?? '00'}+09:00`
    : trimmed;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function zennArticleUrl(username: string | null, slug: string): string | null {
  return username ? `https://zenn.dev/${encodeURIComponent(username)}/articles/${slug}` : null;
}

/** One zenn-cli article file to the intermediate format. */
export function parseArticleFile(
  slug: string,
  text: string,
  options: { username: string | null },
): SourceArticle {
  const parsed = parseFrontmatter(text);
  const fm = parsed.frontmatter;
  const warnings: ImportWarning[] = parsed.warnings.map((w) => ({
    code: w.code,
    message: w.message,
  }));
  if (!parsed.hasFrontmatter) {
    warnings.push({ code: 'frontmatter-missing', message: 'frontmatter がありません' });
  }
  let title = fm.title?.trim() ?? '';
  if (!title) {
    title = slug;
    warnings.push({
      code: 'title-missing',
      message: 'タイトルがないため slug をタイトルにしました',
    });
  }
  let publishedAt: string | null = null;
  if (fm.publishedAt) {
    publishedAt = parseZennDate(fm.publishedAt);
    if (!publishedAt) {
      warnings.push({
        code: 'published-at-invalid',
        message: `published_at を日時として読めません: ${fm.publishedAt}`,
      });
    }
  }
  const published = fm.published === true;
  if (published && publishedAt && Date.parse(publishedAt) > Date.now()) {
    warnings.push({
      code: 'published-at-future',
      message:
        'published_at が未来の日時です (Zenn の予約公開)。取り込み後は承認した時点で公開されます',
    });
  }
  return {
    kind: 'article',
    slug,
    title: title.slice(0, 200),
    emoji: fm.emoji ?? null,
    articleType: fm.type ?? null,
    topics: fm.topics,
    published,
    publishedAt,
    bodyMd: parsed.body.replace(/^\s*\n/, ''),
    originalUrl: published ? zennArticleUrl(options.username, slug) : null,
    warnings,
  };
}

/** Articles of a zenn-cli repository, plus one entry per book (books are not imported). */
export function parseRepo(files: RepoFiles, options: { username: string | null }): SourceArticle[] {
  const articles: SourceArticle[] = [];
  const books = new Map<string, string>();
  for (const [path, bytes] of files) {
    const article = ARTICLE_RE.exec(path);
    if (article) {
      articles.push(parseArticleFile(article[1]!, decoder.decode(bytes), options));
      continue;
    }
    const book = BOOK_RE.exec(path);
    if (book) {
      const title = /^title:\s*["']?(.+?)["']?\s*$/m.exec(decoder.decode(bytes))?.[1] ?? book[1]!;
      books.set(book[1]!, title);
    }
  }
  articles.sort(
    (a, b) =>
      (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.slug.localeCompare(b.slug),
  );
  const bookEntries: SourceArticle[] = [...books].map(([slug, title]) => ({
    kind: 'book',
    slug,
    title,
    emoji: null,
    articleType: null,
    topics: [],
    published: false,
    publishedAt: null,
    bodyMd: null,
    originalUrl: null,
    warnings: [
      { code: 'book-unsupported', message: '本 (books/) の取り込みにはまだ対応していません' },
    ],
  }));
  return [...articles, ...bookEntries];
}
