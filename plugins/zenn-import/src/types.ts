/** Where the articles of an import come from. Every source yields the same SourceArticle list. */
export type SourceKind = 'github' | 'zip' | 'zenn' | 'markdown';

export interface ImportWarning {
  code: string;
  message: string;
}

/** One article (or an unsupported book) of a source, in the intermediate format. */
export interface SourceArticle {
  kind: 'article' | 'book';
  /** Zenn slug (file name of a zenn-cli article, or the slug of the Zenn API). */
  slug: string;
  title: string;
  emoji: string | null;
  articleType: 'tech' | 'idea' | null;
  topics: string[];
  published: boolean;
  /** ISO 8601; the original publish date on Zenn when known. */
  publishedAt: string | null;
  /** Zenn Markdown; null until fetched (Zenn API sources fetch bodies in the background). */
  bodyMd: string | null;
  /** The article on zenn.dev, when it is public there and its URL is known. */
  originalUrl: string | null;
  warnings: ImportWarning[];
}

/** Files of a zenn-cli repository, by path relative to the repository root. */
export type RepoFiles = Map<string, Uint8Array>;
