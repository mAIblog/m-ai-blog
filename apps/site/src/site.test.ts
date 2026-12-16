import { describe, expect, it } from 'vite-plus/test';
import { analyticsSnippet, renderPage } from './site.ts';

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

  it('adds the Web Analytics beacon after the footer only with a site token', () => {
    const page = '<body><!-- site:footer --></body>';
    const options = { mediaBase: 'https://media.example', version: '1.2.3' };
    expect(renderPage(page, '/index.html', options)).not.toContain('cloudflareinsights');
    const html = renderPage(page, '/index.html', { ...options, analyticsToken: 'abc123' });
    expect(html).toContain(
      '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;abc123&quot;}"></script></body>',
    );
  });
});

describe('analyticsSnippet', () => {
  it('is empty without a token and escapes the token', () => {
    expect(analyticsSnippet(undefined)).toBe('');
    expect(analyticsSnippet('  ')).toBe('');
    expect(analyticsSnippet('a"b')).toContain(
      'data-cf-beacon="{&quot;token&quot;:&quot;a\\&quot;b&quot;}"',
    );
  });
});
