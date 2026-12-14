export type PreviewWarningCode =
  | 'empty-body'
  | 'broken-media'
  | 'media-not-finalized'
  | 'foreign-media'
  | 'broken-internal-link'
  | 'insecure-link'
  | 'unsafe-link'
  | (string & {});

export interface PreviewWarning {
  code: PreviewWarningCode;
  message: string;
  line?: number;
}

export interface MarkdownLink {
  url: string;
  image: boolean;
  line: number;
}

const LINK = /(!?)\[[^\]\n]*\]\(\s*<?([^)\s>]*)>?(?:\s+["'(][^)]*)?\)/g;

/** Inline links and images of a Markdown document (fenced code is skipped). */
export function extractLinks(markdown: string): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  let fence: string | null = null;
  markdown.split('\n').forEach((text, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return;
    }
    if (fence !== null) return;
    for (const m of text.matchAll(LINK)) {
      links.push({ url: m[2] ?? '', image: m[1] === '!', line: index + 1 });
    }
  });
  return links;
}
