declare module 'markdown-it-container' {
  import type { MarkdownIt, Token } from 'markdown-it';
  interface ContainerOptions {
    marker?: string;
    validate?(params: string, markup: string): boolean;
    render?(tokens: Token[], idx: number, options: unknown, env: unknown, self: unknown): string;
  }
  export default function container(md: MarkdownIt, name: string, options?: ContainerOptions): void;
}

declare module 'markdown-it-footnote' {
  import type { MarkdownIt } from 'markdown-it';
  export default function footnote(md: MarkdownIt): void;
}
