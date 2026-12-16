// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_HandleSlugDiffRange_getConfig } from './pages/@[handle]/[slug]/diff/[range]';
// prettier-ignore
import type { getConfig as File_HandleSlugIndex_getConfig } from './pages/@[handle]/[slug]/index';
// prettier-ignore
import type { getConfig as File_HandleSlugRevisions_getConfig } from './pages/@[handle]/[slug]/revisions';
// prettier-ignore
import type { getConfig as File_HandleContact_getConfig } from './pages/@[handle]/contact';
// prettier-ignore
import type { getConfig as File_HandleIndex_getConfig } from './pages/@[handle]/index';
// prettier-ignore
import type { getConfig as File_HandleRemoteId_getConfig } from './pages/@[handle]/remote/[id]';
// prettier-ignore
import type { getConfig as File_HandleTopicsTopic_getConfig } from './pages/@[handle]/topics/[topic]';
// prettier-ignore
import type { getConfig as File_Account_getConfig } from './pages/account';
// prettier-ignore
import type { getConfig as File_AdminModeration_getConfig } from './pages/admin/moderation';
// prettier-ignore
import type { getConfig as File_AdminPlugins_getConfig } from './pages/admin/plugins';
// prettier-ignore
import type { getConfig as File_AdminSite_getConfig } from './pages/admin/site';
// prettier-ignore
import type { getConfig as File_AdminUsers_getConfig } from './pages/admin/users';
// prettier-ignore
import type { getConfig as File_Contact_getConfig } from './pages/contact';
// prettier-ignore
import type { getConfig as File_DashboardAgentsConsent_getConfig } from './pages/dashboard/agents/consent';
// prettier-ignore
import type { getConfig as File_DashboardAgentsIndex_getConfig } from './pages/dashboard/agents/index';
// prettier-ignore
import type { getConfig as File_DashboardBlogsBlogIdFederation_getConfig } from './pages/dashboard/blogs/[blogId]/federation';
// prettier-ignore
import type { getConfig as File_DashboardBlogsBlogIdImport_getConfig } from './pages/dashboard/blogs/[blogId]/import';
// prettier-ignore
import type { getConfig as File_DashboardBlogsBlogIdIndex_getConfig } from './pages/dashboard/blogs/[blogId]/index';
// prettier-ignore
import type { getConfig as File_DashboardIndex_getConfig } from './pages/dashboard/index';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdIndex_getConfig } from './pages/dashboard/posts/[id]/index';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdReview_getConfig } from './pages/dashboard/posts/[id]/review';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdRevisions_getConfig } from './pages/dashboard/posts/[id]/revisions';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdSyndication_getConfig } from './pages/dashboard/posts/[id]/syndication';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdTranslations_getConfig } from './pages/dashboard/posts/[id]/translations';
// prettier-ignore
import type { getConfig as File_DashboardRemoteGrantId_getConfig } from './pages/dashboard/remote/[grantId]';
// prettier-ignore
import type { getConfig as File_ForgotPassword_getConfig } from './pages/forgot-password';
// prettier-ignore
import type { getConfig as File_Index_getConfig } from './pages/index';
// prettier-ignore
import type { getConfig as File_Login_getConfig } from './pages/login';
// prettier-ignore
import type { getConfig as File_Me_getConfig } from './pages/me';
// prettier-ignore
import type { getConfig as File_PreviewToken_getConfig } from './pages/preview/[token]';
// prettier-ignore
import type { getConfig as File_Privacy_getConfig } from './pages/privacy';
// prettier-ignore
import type { getConfig as File_ResetPassword_getConfig } from './pages/reset-password';
// prettier-ignore
import type { getConfig as File_Search_getConfig } from './pages/search';
// prettier-ignore
import type { getConfig as File_Signup_getConfig } from './pages/signup';
// prettier-ignore
import type { getConfig as File_Terms_getConfig } from './pages/terms';
// prettier-ignore
import type { getConfig as File_TopicsTopic_getConfig } from './pages/topics/[topic]';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';
// prettier-ignore
import type { getConfig as File_DashboardLayout_getConfig } from './pages/dashboard/_layout';

// prettier-ignore
type Page =
| ({ path: '/@[handle]/[slug]/diff/[range]' } & GetConfigResponse<typeof File_HandleSlugDiffRange_getConfig>)
| ({ path: '/@[handle]/[slug]' } & GetConfigResponse<typeof File_HandleSlugIndex_getConfig>)
| ({ path: '/@[handle]/[slug]/revisions' } & GetConfigResponse<typeof File_HandleSlugRevisions_getConfig>)
| ({ path: '/@[handle]/contact' } & GetConfigResponse<typeof File_HandleContact_getConfig>)
| ({ path: '/@[handle]' } & GetConfigResponse<typeof File_HandleIndex_getConfig>)
| ({ path: '/@[handle]/remote/[id]' } & GetConfigResponse<typeof File_HandleRemoteId_getConfig>)
| ({ path: '/@[handle]/topics/[topic]' } & GetConfigResponse<typeof File_HandleTopicsTopic_getConfig>)
| ({ path: '/account' } & GetConfigResponse<typeof File_Account_getConfig>)
| ({ path: '/admin/moderation' } & GetConfigResponse<typeof File_AdminModeration_getConfig>)
| ({ path: '/admin/plugins' } & GetConfigResponse<typeof File_AdminPlugins_getConfig>)
| ({ path: '/admin/site' } & GetConfigResponse<typeof File_AdminSite_getConfig>)
| ({ path: '/admin/users' } & GetConfigResponse<typeof File_AdminUsers_getConfig>)
| ({ path: '/contact' } & GetConfigResponse<typeof File_Contact_getConfig>)
| ({ path: '/dashboard/agents/consent' } & GetConfigResponse<typeof File_DashboardAgentsConsent_getConfig>)
| ({ path: '/dashboard/agents' } & GetConfigResponse<typeof File_DashboardAgentsIndex_getConfig>)
| ({ path: '/dashboard/blogs/[blogId]/federation' } & GetConfigResponse<typeof File_DashboardBlogsBlogIdFederation_getConfig>)
| ({ path: '/dashboard/blogs/[blogId]/import' } & GetConfigResponse<typeof File_DashboardBlogsBlogIdImport_getConfig>)
| ({ path: '/dashboard/blogs/[blogId]' } & GetConfigResponse<typeof File_DashboardBlogsBlogIdIndex_getConfig>)
| ({ path: '/dashboard' } & GetConfigResponse<typeof File_DashboardIndex_getConfig>)
| ({ path: '/dashboard/posts/[id]' } & GetConfigResponse<typeof File_DashboardPostsIdIndex_getConfig>)
| ({ path: '/dashboard/posts/[id]/review' } & GetConfigResponse<typeof File_DashboardPostsIdReview_getConfig>)
| ({ path: '/dashboard/posts/[id]/revisions' } & GetConfigResponse<typeof File_DashboardPostsIdRevisions_getConfig>)
| ({ path: '/dashboard/posts/[id]/syndication' } & GetConfigResponse<typeof File_DashboardPostsIdSyndication_getConfig>)
| ({ path: '/dashboard/posts/[id]/translations' } & GetConfigResponse<typeof File_DashboardPostsIdTranslations_getConfig>)
| ({ path: '/dashboard/remote/[grantId]' } & GetConfigResponse<typeof File_DashboardRemoteGrantId_getConfig>)
| ({ path: '/forgot-password' } & GetConfigResponse<typeof File_ForgotPassword_getConfig>)
| ({ path: '/' } & GetConfigResponse<typeof File_Index_getConfig>)
| ({ path: '/login' } & GetConfigResponse<typeof File_Login_getConfig>)
| ({ path: '/me' } & GetConfigResponse<typeof File_Me_getConfig>)
| ({ path: '/preview/[token]' } & GetConfigResponse<typeof File_PreviewToken_getConfig>)
| ({ path: '/privacy' } & GetConfigResponse<typeof File_Privacy_getConfig>)
| ({ path: '/reset-password' } & GetConfigResponse<typeof File_ResetPassword_getConfig>)
| ({ path: '/search' } & GetConfigResponse<typeof File_Search_getConfig>)
| ({ path: '/signup' } & GetConfigResponse<typeof File_Signup_getConfig>)
| ({ path: '/terms' } & GetConfigResponse<typeof File_Terms_getConfig>)
| ({ path: '/topics/[topic]' } & GetConfigResponse<typeof File_TopicsTopic_getConfig>);

// prettier-ignore
type Layout =
| ({ path: '/' } & Awaited<ReturnType<typeof File_Layout_getConfig>>)
| ({ path: '/dashboard' } & Awaited<ReturnType<typeof File_DashboardLayout_getConfig>>);

// prettier-ignore
declare module 'waku/router' {
  interface RouteConfig {
    paths: PathsForPages<Page>;
  }
  interface CreatePagesConfig {
    pages: Page;
    layouts: Layout;
  }
  interface SearchCodecsConfig extends SearchCodecsForPages<Page> {}
}
