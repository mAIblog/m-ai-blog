import { HookBus } from '../hooks.ts';
import {
  systemClock,
  type BlobStore,
  type Clock,
  type JobQueue,
  type KeyValueStore,
  type Renderer,
} from '../ports.ts';
import type { Repository } from '../repository.ts';
import { AgentToolRegistry } from '../agent/tools.ts';
import { AccountService } from '../account/account-service.ts';
import { ContactService } from '../contact/contact-service.ts';
import { ReactionService } from '../reactions/reaction-service.ts';
import { SearchService } from '../search/search-service.ts';
import { AgentPolicyService } from './agent-policy-service.ts';
import { AgentQuotaService } from './agent-quota-service.ts';
import { AssetService } from './asset-service.ts';
import { BlogService } from './blog-service.ts';
import { defaultServiceConfig, type ServiceConfig, type ServiceContext } from './context.ts';
import { PostService } from './post-service.ts';
import { PreviewService } from './preview-service.ts';
import { PublicService } from './public-service.ts';
import { RevisionService } from './revision-service.ts';
import { SettingsService } from './settings-service.ts';
import { SitemapService } from './sitemap-service.ts';
import { SuggestionService } from './suggestion-service.ts';
import { AdminService, RegistrationService } from '../admin/admin-service.ts';
import { DelegationService } from '../delegation/delegation-service.ts';
import { FollowService } from '../follow/follow-service.ts';
import { ModerationService } from '../moderation/moderation-service.ts';
import { NotificationService } from '../notifications/notification-service.ts';
import { OrgService } from '../orgs/org-service.ts';
import { SiteService } from '../site/site-service.ts';
import { ThemeService } from '../site/theme-service.ts';

export interface ServiceDeps {
  repo: Repository;
  renderer: Renderer;
  hooks?: HookBus;
  clock?: Clock;
  blobs?: BlobStore | null;
  jobs?: JobQueue | null;
  kv?: KeyValueStore | null;
  config?: Partial<ServiceConfig>;
  /** Extra MCP tools (plugins); built-in tools are registered by the server. */
  agentTools?: AgentToolRegistry;
}

export interface Services {
  context: ServiceContext;
  blogs: BlogService;
  posts: PostService;
  revisions: RevisionService;
  settings: SettingsService;
  assets: AssetService;
  public: PublicService;
  site: SiteService;
  /** sitemap.xml and robots.txt. */
  sitemap: SitemapService;
  themes: ThemeService;
  suggestions: SuggestionService;
  agentPolicies: AgentPolicyService;
  /** Daily quotas of agent operations (rate limiting of MCP connections). */
  agentQuotas: AgentQuotaService;
  previews: PreviewService;
  agentTools: AgentToolRegistry;
  notifications: NotificationService;
  follows: FollowService;
  registration: RegistrationService;
  admin: AdminService;
  orgs: OrgService;
  delegation: DelegationService;
  /** Blocks, reports and suspended servers (design §7.6). */
  moderation: ModerationService;
  /** Account deletion (design §3.1). */
  accounts: AccountService;
  /** Contact forms of the instance operator and of blogs (design §6.2). */
  contact: ContactService;
  /** Emoji reactions to posts (design §7.7). */
  reactions: ReactionService;
  /** Site search and topic pages (design §4.3). */
  search: SearchService;
}

export function createServices(deps: ServiceDeps): Services {
  const context: ServiceContext = {
    repo: deps.repo,
    renderer: deps.renderer,
    hooks: deps.hooks ?? new HookBus(),
    clock: deps.clock ?? systemClock,
    blobs: deps.blobs ?? null,
    jobs: deps.jobs ?? null,
    kv: deps.kv ?? null,
    config: { ...defaultServiceConfig, ...deps.config },
    federation: null,
    translations: null,
    postMeta: null,
  };
  const posts = new PostService(context);
  const suggestions = new SuggestionService(context, posts);
  const admin = new AdminService(context);
  return {
    context,
    blogs: new BlogService(context),
    posts,
    revisions: new RevisionService(context),
    settings: new SettingsService(context),
    assets: new AssetService(context),
    public: new PublicService(context),
    site: new SiteService(context),
    sitemap: new SitemapService(context),
    themes: new ThemeService(context),
    suggestions,
    agentPolicies: new AgentPolicyService(context),
    agentQuotas: new AgentQuotaService(context),
    previews: new PreviewService(context),
    agentTools: deps.agentTools ?? new AgentToolRegistry(),
    notifications: new NotificationService(context),
    follows: new FollowService(context),
    registration: new RegistrationService(context),
    admin,
    orgs: new OrgService(context),
    delegation: new DelegationService(context, posts, suggestions),
    moderation: new ModerationService(context, posts, admin),
    accounts: new AccountService(context),
    contact: new ContactService(context),
    reactions: new ReactionService(context),
    search: new SearchService(context),
  };
}

export * from './agent-policy-service.ts';
export * from './agent-quota-service.ts';
export * from './asset-service.ts';
export * from './blog-service.ts';
export * from './context.ts';
export * from './permissions.ts';
export * from './post-service.ts';
export * from './preview-service.ts';
export * from './public-service.ts';
export * from './revision-service.ts';
export * from './settings-service.ts';
export * from './sitemap-service.ts';
export * from './suggestion-service.ts';
