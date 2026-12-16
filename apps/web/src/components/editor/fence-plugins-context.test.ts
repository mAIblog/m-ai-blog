import { renderMarkdown } from '@m-ai-blog/markdown';
import { describe, expect, it } from 'vite-plus/test';
import { fenceRenderersFor } from './fence-plugins-context.ts';

const DOC =
  '# t\n\n```kumihimo\ndevice a "A" { out SDI : sdi }\ndevice b "B" { in SDI : sdi }\na.SDI -> b.SDI : sdi\n```\n';

describe('fenceRenderersFor', () => {
  it('loads the renderer of an enabled plugin when the text has its fence', async () => {
    const fences = await fenceRenderersFor(DOC, ['kumihimo']);
    expect(fences).toHaveLength(1);
    const out = await renderMarkdown(DOC, { fences });
    expect(out.html).toContain('<figure class="kumihimo kumihimo-themed">');
  });

  it('matches the khm alias and tilde fences', async () => {
    expect(await fenceRenderersFor('~~~khm\nx\n~~~', ['kumihimo'])).toHaveLength(1);
  });

  it('loads nothing when the plugin is off or no fence uses it', async () => {
    expect(await fenceRenderersFor(DOC, [])).toEqual([]);
    expect(await fenceRenderersFor('```kumihimox\n```\nkumihimo in prose', ['kumihimo'])).toEqual(
      [],
    );
  });
});
