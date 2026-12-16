import { renderMarkdown } from '@m-ai-blog/markdown';
import { describe, expect, it } from 'vite-plus/test';
import { kumihimo } from './index.ts';
import { MAX_SOURCE_LENGTH, scopeIds } from './render.ts';

const fences = kumihimo.fences!;
const SOURCE = [
  'device cam "SONY FX3"  as camera   { out SDI : sdi }',
  'device sw  "ATEM Mini" as switcher { in 1..8 : sdi  out PGM : sdi }',
  'device rec "HyperDeck" as recorder { in SDI : sdi }',
  'cam.SDI -> sw.1     : sdi 30m "V-01" [color=blue]',
  'sw.PGM  -> rec.SDI  : sdi 2m  "V-10"',
].join('\n');

const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\`\n`;

describe('kumihimo plugin', () => {
  it('draws a light and a dark diagram for a kumihimo fence', async () => {
    const out = await renderMarkdown(fence('kumihimo', SOURCE), { fences });
    expect(out.html).toContain('<figure class="kumihimo kumihimo-themed">');
    expect(out.html.match(/<svg /g)).toHaveLength(2);
    expect(out.html).toContain('<div class="kumihimo-light">');
    expect(out.html).toContain('<div class="kumihimo-dark">');
    expect(out.html).toContain('ATEM Mini');
    expect(out.html).not.toContain('code-block');
    // Every marker reference points at an id of its own drawing.
    const ids = new Set([...out.html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const refs = [...out.html.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ids.has(ref)).toBe(true);
    expect([...ids].every((id) => /^khm-[0-9a-f]{8}-(light|dark)-/.test(id!))).toBe(true);
  });

  it('accepts the khm alias and a theme pinned in the source', async () => {
    const out = await renderMarkdown(fence('khm', `diagram { theme: mono }\n${SOURCE}`), {
      fences,
    });
    expect(out.html).toContain('<figure class="kumihimo">');
    expect(out.html.match(/<svg /g)).toHaveLength(1);
  });

  it('reports wiring problems as render warnings', async () => {
    const source = [
      'device cam "Camera" { out HDMI : hdmi }',
      'device mon "Monitor" { in SDI : sdi }',
      'cam.HDMI -> mon.SDI : hdmi',
    ].join('\n');
    const out = await renderMarkdown(fence('kumihimo', source), { fences });
    expect(out.html).toContain('<svg ');
    expect(
      out.warnings.some((w) => w.code === 'fence-render' && w.message.startsWith('kumihimo')),
    ).toBe(true);
  });

  it('leaves very long sources as code', async () => {
    const out = await renderMarkdown(fence('kumihimo', '#'.repeat(MAX_SOURCE_LENGTH + 1)), {
      fences,
    });
    expect(out.html).toContain('code-block');
    expect(out.warnings[0]?.message).toContain('大きすぎる');
  });

  it('scopes ids and references', () => {
    expect(scopeIds('<marker id="a"/><path marker-end="url(#a)"/>', 'p-')).toBe(
      '<marker id="p-a"/><path marker-end="url(#p-a)"/>',
    );
  });
});
