import { renderMarkdown } from '@m-ai-blog/markdown';
import { kumihimo } from '../src/index.ts';

const SOURCE = [
  '```kumihimo',
  'device cam "SONY FX3"  as camera   { out SDI : sdi }',
  'device sw  "ATEM Mini" as switcher { in 1..8 : sdi  out PGM : sdi }',
  'device rec "HyperDeck" as recorder { in SDI : sdi }',
  'device mic "SM58" as mic { out XLR : xlr }',
  'cam.SDI -> sw.1     : sdi 30m "V-01" [color=blue]',
  'sw.PGM  -> rec.SDI  : sdi 2m  "V-10"',
  'mic.XLR -> sw.2 : xlr 5m "A-01"',
  '```',
].join('\n');

export default {
  async fetch(): Promise<Response> {
    const started = Date.now();
    const out = await renderMarkdown(SOURCE, { fences: kumihimo.fences ?? [] });
    return Response.json({
      ms: Date.now() - started,
      svgs: (out.html.match(/<svg /g) ?? []).length,
      length: out.html.length,
      warnings: out.warnings.map((w) => w.message),
    });
  },
};
