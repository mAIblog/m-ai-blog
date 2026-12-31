import { MAIBLOG_VERSION, MAX_SEARCH_QUERY_LENGTH, releaseUrlOf } from '@m-ai-blog/core';
import type { ReactNode } from 'react';
import { ShareButtons } from '../components/site/share-buttons.tsx';
import { ThemeToggle } from '../components/site/theme-toggle.tsx';
import { pageOwnsOgImage } from '../lib/og-image.ts';
import { shareableUrl, sharePlacement } from '../lib/share.ts';
import { ogLocale, robotsDirective } from '../lib/seo.ts';
import { documentLanguage, siteSettings } from '../lib/seo-server.ts';
import {
  getServices,
  getViewer,
  orNull,
  readCookie,
  requestUrl,
  serverEnv,
} from '../lib/site-server.ts';
import {
  WEB_ANALYTICS_BEACON_SRC,
  webAnalyticsBeaconConfig,
  webAnalyticsTokenFor,
} from '../lib/web-analytics.ts';
import '@m-ai-blog/markdown/katex.css';
import '../styles/site.css';
import '../styles.css';

const DEFAULT_SITE_NAMES = new Set(['m-ai-blog', 'mAIblog']);

export default async function RootLayout({ children }: { children: ReactNode }) {
  const services = getServices();
  const url = requestUrl();
  const [site, viewer, lang] = await Promise.all([siteSettings(), getViewer(), documentLanguage()]);
  const robots = robotsDirective(url.pathname);

  let theme = await services.themes.active();
  let previewing = false;
  const previewId = url.searchParams.get('theme-preview');
  if (previewId && viewer?.isAdmin) {
    const preview = await orNull(() => services.themes.preview(viewer.principal, previewId));
    if (preview) {
      theme = preview;
      previewing = true;
    }
  }

  const cookieMode = readCookie('mb-color-mode');
  const mode = cookieMode === 'light' || cookieMode === 'dark' ? cookieMode : 'system';
  const ogImage = new URL(site.ogpUrl ?? '/brand/ogp.png', url.origin).toString();
  const { layout, scheme, name: themeName } = theme.manifest;
  const analyticsToken = webAnalyticsTokenFor(serverEnv(), url.pathname);

  return (
    <>
      <style href={`mb-theme-${theme.id}`} precedence="mb-theme">
        {theme.css}
      </style>
      {site.faviconUrl ? (
        <link rel="icon" href={site.faviconUrl} />
      ) : (
        <>
          <link rel="icon" href="/favicon.ico" sizes="any" />
          <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png" />
        </>
      )}
      <link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />
      <link rel="alternate" type="application/rss+xml" title={site.name} href="/feed.xml" />
      <meta name="theme-color" content={scheme === 'dark-only' ? '#1f2023' : '#efeeeb'} />
      <meta property="og:site_name" content={site.name} />
      <meta property="og:locale" content={ogLocale(lang)} />
      {robots && <meta name="robots" content={robots} />}
      {/* Post and blog pages add their own image (OGP Worker) instead. */}
      {!pageOwnsOgImage(url.pathname, Boolean(serverEnv().OGP)) && (
        <meta property="og:image" content={ogImage} />
      )}
      <meta name="twitter:card" content="summary_large_image" />
      {site.tagline && <meta name="description" content={site.tagline} />}

      <div className="site" data-list={layout.list} data-header={layout.header}>
        {previewing && (
          <div className="preview-banner" role="status">
            テーマ「{themeName}」をプレビュー中(まだ適用されていません)
            <a href="/admin/site">サイト設定に戻る</a>
          </div>
        )}
        <header className="site-header">
          <div className="site-header-inner">
            <a href="/" className="brand" aria-label={`${site.name} トップ`}>
              {site.logoUrl && site.logoDarkUrl ? (
                <>
                  <img className="brand-logo logo-light" src={site.logoUrl} alt={site.name} />
                  <img className="brand-logo logo-dark" src={site.logoDarkUrl} alt="" />
                </>
              ) : site.logoUrl ? (
                <img className="brand-logo" src={site.logoUrl} alt={site.name} />
              ) : DEFAULT_SITE_NAMES.has(site.name) ? (
                <>
                  <img
                    className="brand-logo logo-light"
                    src="/brand/mAIblog-logo.svg"
                    alt="mAIblog"
                  />
                  <img
                    className="brand-logo logo-dark"
                    src="/brand/mAIblog-logo-inverse.svg"
                    alt=""
                  />
                </>
              ) : (
                <>
                  <img className="brand-mark" src="/brand/mAIblog-mark-small.svg" alt="" />
                  <span className="brand-name">{site.name}</span>
                </>
              )}
            </a>
            {site.tagline && layout.header === 'centered' && (
              <p className="site-tagline">{site.tagline}</p>
            )}
            <form className="site-search" action="/search" method="get" role="search">
              <input
                type="search"
                name="q"
                maxLength={MAX_SEARCH_QUERY_LENGTH}
                placeholder="記事を検索"
                aria-label="記事を検索"
              />
            </form>
            <nav className="site-nav" aria-label="サイト">
              {viewer ? (
                <>
                  {/* Wide screens show the links inline; narrow ones fold them into the menu. */}
                  <span className="site-nav-links">
                    <ViewerLinks isAdmin={viewer.isAdmin} />
                  </span>
                  <details className="site-menu">
                    <summary>メニュー</summary>
                    <div className="site-menu-panel">
                      <ViewerLinks isAdmin={viewer.isAdmin} />
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <a href="/login">ログイン</a>
                  <a href="/signup">新規登録</a>
                </>
              )}
              {scheme === 'auto' && <ThemeToggle initial={mode} />}
            </nav>
          </div>
        </header>
        <main className="site-main">{children}</main>
        {/* Articles place theirs under the text; other public pages get them above the footer. */}
        {sharePlacement(url.pathname) === 'layout' && (
          <div className="page-share">
            <ShareButtons url={shareableUrl(url)} />
          </div>
        )}
        <footer className="site-footer">
          <div className="site-footer-inner">
            <span>{site.name}</span>
            <a href="/feed.xml" title="このサイトの全ブログの新着">
              サイト全体の RSS
            </a>
            {site.legal.terms && <a href="/terms">利用規約</a>}
            {site.legal.privacy && <a href="/privacy">プライバシーポリシー</a>}
            {site.contactForm && <a href="/contact">運営者へのお問い合わせ</a>}
            <span className="muted">
              Powered by mAIblog{' '}
              <a href={releaseUrlOf()} rel="noopener">
                v{MAIBLOG_VERSION}
              </a>
            </span>
            {serverEnv().OGP && (
              <span className="muted">
                OGP 画像の絵文字:{' '}
                <a href="https://github.com/jdecked/twemoji" rel="noopener noreferrer">
                  Twemoji
                </a>{' '}
                (
                <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener noreferrer">
                  CC-BY 4.0
                </a>
                )
              </span>
            )}
          </div>
        </footer>
      </div>
      {analyticsToken && (
        <script
          defer
          src={WEB_ANALYTICS_BEACON_SRC}
          data-cf-beacon={webAnalyticsBeaconConfig(analyticsToken)}
        />
      )}
    </>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};

/** The signed-in viewer's links (inline in the header, or inside the menu on narrow screens). */
function ViewerLinks({ isAdmin }: { isAdmin: boolean }) {
  return (
    <>
      <a href="/me">マイページ</a>
      <a href="/dashboard">ダッシュボード</a>
      <a href="/account">アカウント</a>
      {isAdmin && <a href="/admin/site">サイト設定</a>}
      {isAdmin && <a href="/admin/plugins">プラグイン</a>}
      {isAdmin && <a href="/admin/moderation">モデレーション</a>}
    </>
  );
}
