import { describe, expect, it } from 'vite-plus/test';
import { renderPage } from './site.ts';

describe('renderPage', () => {
  it('shows the product version in the footer, linked to its release', () => {
    const html = renderPage('<body><!-- site:footer --></body>', '/index.html', {
      mediaBase: 'https://media.example',
      version: '1.2.3',
    });
    expect(html).toContain(
      '<a class="site-footer__version" href="https://github.com/mAIblog/m-ai-blog/releases/tag/v1.2.3">v1.2.3</a>',
    );
  });
});
