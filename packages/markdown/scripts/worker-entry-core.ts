// Same as worker-entry.ts but without Shiki, to measure the core bundle size.
import { parseFrontmatter, renderMarkdown } from '../src/index.ts';
import { SAMPLE_MARKDOWN } from './sample.ts';

export default {
  async fetch(request: Request): Promise<Response> {
    const markdown = request.method === 'POST' ? await request.text() : SAMPLE_MARKDOWN;
    const { frontmatter } = parseFrontmatter(markdown);
    const result = await renderMarkdown(markdown);
    return Response.json({ frontmatter, ...result });
  },
};
