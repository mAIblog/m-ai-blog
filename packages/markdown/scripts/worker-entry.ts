// Worker used by verify-workers.mjs to run the renderer inside workerd (with Shiki).
import { parseFrontmatter, renderMarkdown } from '../src/index.ts';
import { getShikiHighlighter } from '../src/shiki.ts';
import { SAMPLE_MARKDOWN } from './sample.ts';

export default {
  async fetch(request: Request): Promise<Response> {
    const markdown = request.method === 'POST' ? await request.text() : SAMPLE_MARKDOWN;
    const { frontmatter } = parseFrontmatter(markdown);
    const result = await renderMarkdown(markdown, { highlighter: getShikiHighlighter() });
    return Response.json({ frontmatter, ...result });
  },
};
