import container from 'markdown-it-container';
import type { MarkdownIt, Token } from 'markdown-it';

// Zenn compatible ":::message", ":::message alert" and ":::details title".
// Containers nest by using a longer fence for the outer block ("::::details" ... "::::").
const MESSAGE_RE = /^message\s*(alert)?$/;
const DETAILS_RE = /^details\s+(.*)$/;

export function containerPlugin(md: MarkdownIt): void {
  md.use(container, 'message', {
    validate: (params: string) => MESSAGE_RE.test(params.trim()),
    render(tokens: Token[], idx: number) {
      const token = tokens[idx]!;
      if (token.nesting !== 1) return '</div></aside>\n';
      const kind = MESSAGE_RE.exec(token.info.trim())?.[1] === 'alert' ? 'alert' : 'message';
      return `<aside class="msg ${kind}"><span class="msg-symbol">!</span><div class="msg-content">`;
    },
  });
  md.use(container, 'details', {
    validate: (params: string) => DETAILS_RE.test(params.trim()),
    render(tokens: Token[], idx: number) {
      const token = tokens[idx]!;
      if (token.nesting !== 1) return '</div></details>\n';
      const summary = DETAILS_RE.exec(token.info.trim())?.[1] ?? '';
      return `<details><summary>${md.utils.escapeHtml(summary)}</summary><div class="details-content">`;
    },
  });
}
