import { describe, expect, it } from 'vite-plus/test';
import { analyticsSnippet, renderPage, serializeJsonLd } from './site.ts';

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

  it('adds WebSite and SoftwareApplication structured data to the top pages only', () => {
    const options = { mediaBase: 'https://media.example', version: '1.2.3' };
    const ldOf = (html: string) => {
      const match = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html);
      return match ? (JSON.parse(match[1]!) as { '@graph': Array<Record<string, unknown>> }) : null;
    };
    const top = ldOf(renderPage('<head><!-- site:head --></head>', '/en/index.html', options));
    expect(top?.['@graph'].map((n) => n['@type'])).toEqual(['WebSite', 'SoftwareApplication']);
    expect(top?.['@graph'][0]).toMatchObject({ url: 'https://maiblog.dev/en/', inLanguage: 'en' });
    expect(top?.['@graph'][1]).toMatchObject({ softwareVersion: '1.2.3' });
    expect(
      ldOf(renderPage('<head><!-- site:head --></head>', '/guide/index.html', options)),
    ).toBeNull();
  });

  it('escapes markup in JSON-LD', () => {
    const json = serializeJsonLd({ name: '</script><b>&' });
    expect(json).not.toContain('<');
    expect(json).not.toContain('>');
    expect(JSON.parse(json)).toEqual({ name: '</script><b>&' });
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
