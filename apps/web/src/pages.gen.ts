// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_DashboardBlogsBlogId_getConfig } from './pages/dashboard/blogs/[blogId]';
// prettier-ignore
import type { getConfig as File_DashboardIndex_getConfig } from './pages/dashboard/index';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdIndex_getConfig } from './pages/dashboard/posts/[id]/index';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdReview_getConfig } from './pages/dashboard/posts/[id]/review';
// prettier-ignore
import type { getConfig as File_DashboardPostsIdRevisions_getConfig } from './pages/dashboard/posts/[id]/revisions';
// prettier-ignore
import type { getConfig as File_Index_getConfig } from './pages/index';
// prettier-ignore
import type { getConfig as File_Login_getConfig } from './pages/login';
// prettier-ignore
import type { getConfig as File_Signup_getConfig } from './pages/signup';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';
// prettier-ignore
import type { getConfig as File_DashboardLayout_getConfig } from './pages/dashboard/_layout';

// prettier-ignore
type Page =
| ({ path: '/dashboard/blogs/[blogId]' } & GetConfigResponse<typeof File_DashboardBlogsBlogId_getConfig>)
| ({ path: '/dashboard' } & GetConfigResponse<typeof File_DashboardIndex_getConfig>)
| ({ path: '/dashboard/posts/[id]' } & GetConfigResponse<typeof File_DashboardPostsIdIndex_getConfig>)
| ({ path: '/dashboard/posts/[id]/review' } & GetConfigResponse<typeof File_DashboardPostsIdReview_getConfig>)
| ({ path: '/dashboard/posts/[id]/revisions' } & GetConfigResponse<typeof File_DashboardPostsIdRevisions_getConfig>)
| ({ path: '/' } & GetConfigResponse<typeof File_Index_getConfig>)
| ({ path: '/login' } & GetConfigResponse<typeof File_Login_getConfig>)
| ({ path: '/signup' } & GetConfigResponse<typeof File_Signup_getConfig>);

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
