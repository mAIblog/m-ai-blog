import { LEGAL_KINDS, legalTemplate, type LegalKind } from '@m-ai-blog/core';
import { requestRedirect } from 'waku/router/server';
import { ContactSettingsForm } from '../../components/contact-settings.tsx';
import { RegistrationPanel } from '../../components/site/registration-panel.tsx';
import { SearchReindexPanel } from '../../components/site/search-reindex-panel.tsx';
import { SiteAdmin } from '../../components/site/site-admin.tsx';
import { getServices, getViewer } from '../../lib/site-server.ts';

export default async function SiteAdminPage() {
  const viewer = await getViewer();
  if (!viewer) {
    requestRedirect('/login');
    return null;
  }
  if (!viewer.isAdmin) {
    return (
      <section>
        <title>サイト設定</title>
        <h1 className="page-title">サイト設定</h1>
        <p className="muted">この画面はインスタンス管理者だけが使えます。</p>
      </section>
    );
  }
  const services = getServices();
  const [site, themes, revisionDisplay, registrationMode, general, legal, searchPending] =
    await Promise.all([
      services.site.getSite(),
      services.themes.list(viewer.principal),
      services.settings.getInstanceRevisionDisplay(),
      services.registration.getMode(),
      services.settings.getInstanceGeneral(),
      services.site.getLegalSettings(viewer.principal),
      services.search.pendingReindex(viewer.principal),
    ]);
  const legalTemplates = Object.fromEntries(
    LEGAL_KINDS.map((kind) => [kind, legalTemplate(kind, site.name)]),
  ) as Record<LegalKind, string>;
  return (
    <section className="admin">
      <title>サイト設定</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">サイト設定</h1>
      <p className="muted small">
        <a href="/admin/users">ユーザー管理 (承認待ち・招待リンク)</a>
      </p>
      <SiteAdmin
        site={site}
        themes={themes}
        revisionDisplay={revisionDisplay}
        publishGraceMinutes={general.publishGraceMinutes}
        allowAgentExpedite={general.allowAgentExpedite}
        agentDailyLimits={general.agentDailyLimits}
        legal={legal}
        legalTemplates={legalTemplates}
      />
      <RegistrationPanel initial={registrationMode} />
      <SearchReindexPanel initialRemaining={searchPending} />
      <section className="admin-panel">
        <h2 className="admin-panel-title">運営者への問い合わせフォーム</h2>
        <p className="muted small">
          このインスタンスの運営者あての問い合わせフォーム (/contact)
          です。任意で、既定では無効です。有効にするとフッターにリンクが出ます。ページには「各ブログの記事や著者への問い合わせは受け付けていません」と明記します。ブログごとのフォームは、各ブログの設定で別に有効にできます。
        </p>
        <ContactSettingsForm endpoint="/api/site/contact" publicPath="/contact" variant="admin" />
      </section>
    </section>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
