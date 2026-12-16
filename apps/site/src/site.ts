export type Lang = 'ja' | 'en';
type Section = 'home' | 'guide' | 'setup' | null;

export const ORIGIN = 'https://maiblog.dev';
export const INSTANCE_URL = 'https://blog.maiblog.dev';
export const REPO_URL = 'https://github.com/mAIblog/m-ai-blog';
export const DEFAULT_MEDIA_BASE = 'https://media.maiblog.dev';

interface PageMeta {
  lang: Lang;
  title: string;
  description: string;
  section: Section;
  /** The same page in the other language (hreflang); null for pages that are not indexed. */
  alternate: string | null;
}

/** Every page, keyed by its URL path. The HTML files under apps/site hold only the main content. */
const PAGES: Record<string, PageMeta> = {
  '/': {
    lang: 'ja',
    title: 'mAIblog — AI と推敲して、あなたが確かめてから公開するブログ基盤',
    description:
      'mAIblog は、AI エージェントと MCP でつながり、人間の承認を経て公開するセルフホスト型のブログ基盤です。Cloudflare Workers で動き、ActivityPub でほかのサーバーともつながります。',
    section: 'home',
    alternate: '/en/',
  },
  '/guide/': {
    lang: 'ja',
    title: '使い方 — mAIblog',
    description:
      '登録、記事の作成、AI エージェントの接続 (MCP と OAuth)、レビュー、承認、配信までの流れを順に説明します。',
    section: 'guide',
    alternate: '/en/guide/',
  },
  '/setup/': {
    lang: 'ja',
    title: 'セットアップ — mAIblog',
    description:
      'mAIblog を自分の Cloudflare アカウントに入れる手順です。リソースの作成、シークレット、マイグレーション、デプロイ、カスタムドメインまで。',
    section: 'setup',
    alternate: '/en/setup/',
  },
  '/en/': {
    lang: 'en',
    title: 'mAIblog — Write with AI, publish only what you have checked',
    description:
      'mAIblog is a self-hosted blog platform. AI agents connect over MCP to draft and suggest; a human approves every publish. Runs on Cloudflare Workers and federates over ActivityPub.',
    section: 'home',
    alternate: '/',
  },
  '/en/guide/': {
    lang: 'en',
    title: 'Guide — mAIblog',
    description:
      'From signing up to writing, connecting an AI agent (MCP + OAuth), review, approval and delivery.',
    section: 'guide',
    alternate: '/guide/',
  },
  '/en/setup/': {
    lang: 'en',
    title: 'Self-hosting — mAIblog',
    description:
      'Install mAIblog on your own Cloudflare account: resources, secrets, migrations, deploy and a custom domain.',
    section: 'setup',
    alternate: '/setup/',
  },
  '/404': {
    lang: 'ja',
    title: 'ページが見つかりません — mAIblog',
    description: 'お探しのページは見つかりませんでした。',
    section: null,
    alternate: null,
  },
};

/** HTML entry files relative to apps/site (Vite build inputs). */
export const PAGE_FILES = Object.keys(PAGES).map((path) =>
  path === '/404' ? '404.html' : `${path.slice(1)}index.html`,
);

const UI = {
  ja: {
    skip: '本文へスキップ',
    home: 'mAIblog トップ',
    nav: 'メイン',
    features: '特徴',
    guide: '使い方',
    setup: 'セットアップ',
    other: { label: 'English', short: 'EN' },
    instance: '公式インスタンス',
    license: 'MIT ライセンス',
    fonts: 'ロゴと見出しの書体: Barlow Condensed (SIL Open Font License 1.1)',
    made: 'つくった人',
  },
  en: {
    skip: 'Skip to content',
    home: 'mAIblog home',
    nav: 'Main',
    features: 'Features',
    guide: 'Guide',
    setup: 'Self-host',
    other: { label: '日本語', short: 'JA' },
    instance: 'Official instance',
    license: 'MIT License',
    fonts: 'Logo and display type: Barlow Condensed (SIL Open Font License 1.1)',
    made: 'Made by',
  },
} as const;

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** JSON for a <script type="application/ld+json">: <, > and & as Unicode escapes. */
export const serializeJsonLd = (data: unknown): string =>
  JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');

/** Structured data of the top pages: the site (WebSite) and the product (SoftwareApplication). */
export function structuredData(page: PageMeta, url: string, version: string): unknown {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${ORIGIN}/#website`,
        name: 'mAIblog',
        url,
        description: page.description,
        inLanguage: page.lang,
      },
      {
        '@type': 'SoftwareApplication',
        name: 'mAIblog',
        description: page.description,
        url,
        applicationCategory: 'WebApplication',
        operatingSystem: 'Cloudflare Workers',
        softwareVersion: version,
        license: `${REPO_URL}/blob/main/LICENSE`,
        downloadUrl: REPO_URL,
        image: `${ORIGIN}/ogp.png`,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        author: { '@type': 'Person', name: 'SASAPIYO', url: 'https://github.com/sasagar' },
      },
    ],
  };
}

const homeOf = (lang: Lang): string => (lang === 'ja' ? '/' : '/en/');

function head(path: string, page: PageMeta, version: string): string {
  const url = `${ORIGIN}${path}`;
  const lines = [
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(page.title)}</title>`,
    `<meta name="description" content="${escapeHtml(page.description)}" />`,
    '<meta name="color-scheme" content="light dark" />',
    '<meta name="theme-color" content="#efeeeb" media="(prefers-color-scheme: light)" />',
    '<meta name="theme-color" content="#1c1d20" media="(prefers-color-scheme: dark)" />',
    '<link rel="icon" href="/favicon.ico" sizes="any" />',
    '<link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png" />',
    '<link rel="icon" type="image/png" sizes="16x16" href="/brand/favicon-16.png" />',
    '<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />',
    '<link rel="preload" href="/fonts/barlow-condensed-latin-700.woff2" as="font" type="font/woff2" crossorigin />',
    '<link rel="stylesheet" href="/src/styles.css" />',
  ];
  if (page.alternate) {
    const ja = page.lang === 'ja' ? path : page.alternate;
    const en = page.lang === 'en' ? path : page.alternate;
    lines.push(
      `<link rel="canonical" href="${url}" />`,
      `<link rel="alternate" hreflang="ja" href="${ORIGIN}${ja}" />`,
      `<link rel="alternate" hreflang="en" href="${ORIGIN}${en}" />`,
      `<link rel="alternate" hreflang="x-default" href="${ORIGIN}${ja}" />`,
    );
  } else {
    lines.push('<meta name="robots" content="noindex" />');
  }
  lines.push(
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="mAIblog" />',
    `<meta property="og:title" content="${escapeHtml(page.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(page.description)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${ORIGIN}/ogp.png" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta property="og:image:alt" content="mAIblog" />',
    `<meta property="og:locale" content="${page.lang === 'ja' ? 'ja_JP' : 'en_US'}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
  );
  if (page.section === 'home') {
    lines.push(
      `<script type="application/ld+json">${serializeJsonLd(structuredData(page, url, version))}</script>`,
    );
  }
  return lines.join('\n    ');
}

function header(page: PageMeta): string {
  const t = UI[page.lang];
  const home = homeOf(page.lang);
  const current = (section: Section) => (page.section === section ? ' aria-current="page"' : '');
  const other = page.alternate ?? homeOf(page.lang === 'ja' ? 'en' : 'ja');
  const otherLang = page.lang === 'ja' ? 'en' : 'ja';
  return `<a class="skip" href="#main">${t.skip}</a>
    <header class="site-header">
      <div class="wrap site-header__inner">
        <a class="brand" href="${home}"${current('home')}>
          <picture>
            <source srcset="/brand/mAIblog-logo-inverse.svg" media="(prefers-color-scheme: dark)" />
            <img src="/brand/mAIblog-logo.svg" alt="${t.home}" width="88" height="30" />
          </picture>
        </a>
        <nav aria-label="${t.nav}">
          <ul class="site-nav">
            <li><a href="${home}#features">${t.features}</a></li>
            <li><a href="${home}guide/"${current('guide')}>${t.guide}</a></li>
            <li><a href="${home}setup/"${current('setup')}>${t.setup}</a></li>
            <li><a href="${REPO_URL}">GitHub</a></li>
            <li>
              <a class="lang-switch" href="${other}" hreflang="${otherLang}" lang="${otherLang}"
                ><span aria-hidden="true">${t.other.short}</span><span class="sr-only">${t.other.label}</span></a
              >
            </li>
          </ul>
        </nav>
      </div>
    </header>`;
}

function footer(page: PageMeta, version: string): string {
  const t = UI[page.lang];
  const home = homeOf(page.lang);
  return `<footer class="site-footer">
      <div class="wrap site-footer__inner">
        <div class="site-footer__brand">
          <img src="/brand/mAIblog-mark.svg" alt="" width="40" height="40" />
          <p>
            mAIblog
            <a class="site-footer__version" href="${REPO_URL}/releases/tag/v${version}">v${version}</a>
          </p>
        </div>
        <ul class="site-footer__links">
          <li><a href="${INSTANCE_URL}">${t.instance}</a></li>
          <li><a href="${REPO_URL}">GitHub</a></li>
          <li><a href="${REPO_URL}/blob/main/LICENSE">${t.license}</a></li>
          <li><a href="${home}guide/">${t.guide}</a></li>
          <li><a href="${home}setup/">${t.setup}</a></li>
        </ul>
        <p class="site-footer__note">
          ${t.made} <a href="https://github.com/sasagar">SASAPIYO</a> · ${t.fonts}
        </p>
      </div>
    </footer>`;
}

/** Cloudflare Web Analytics beacon (manual setup), or nothing without a site token. */
export function analyticsSnippet(token: string | undefined): string {
  const value = token?.trim();
  if (!value) return '';
  const config = escapeHtml(JSON.stringify({ token: value }));
  return `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="${config}"></script>`;
}

const pathOf = (htmlPath: string): string => {
  if (htmlPath.endsWith('/404.html')) return '/404';
  return htmlPath.replace(/index\.html$/, '');
};

/**
 * Fills the placeholders of one page: head, header, footer (with the product version), the
 * video base URL and, with a site token, the Web Analytics beacon after the footer.
 */
export function renderPage(
  html: string,
  htmlPath: string,
  options: { mediaBase: string; version: string; analyticsToken?: string },
): string {
  const path = pathOf(htmlPath);
  const page = PAGES[path];
  if (!page) throw new Error(`apps/site: no page metadata for ${htmlPath}`);
  return html
    .replace('<!-- site:head -->', () => head(path, page, options.version))
    .replace('<!-- site:header -->', header(page))
    .replace(
      '<!-- site:footer -->',
      [footer(page, options.version), analyticsSnippet(options.analyticsToken)]
        .filter(Boolean)
        .join('\n    '),
    )
    .replaceAll('%MEDIA_BASE%', options.mediaBase);
}
