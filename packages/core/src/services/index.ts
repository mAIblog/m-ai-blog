import { HookBus } from '../hooks.ts';
import { systemClock, type BlobStore, type Clock, type JobQueue, type Renderer } from '../ports.ts';
import type { Repository } from '../repository.ts';
import { AssetService } from './asset-service.ts';
import { BlogService } from './blog-service.ts';
import { defaultServiceConfig, type ServiceConfig, type ServiceContext } from './context.ts';
import { PostService } from './post-service.ts';
import { PublicService } from './public-service.ts';
import { RevisionService } from './revision-service.ts';
import { SettingsService } from './settings-service.ts';
import { SiteService } from '../site/site-service.ts';
import { ThemeService } from '../site/theme-service.ts';

export interface ServiceDeps {
  repo: Repository;
  renderer: Renderer;
  hooks?: HookBus;
  clock?: Clock;
  blobs?: BlobStore | null;
  jobs?: JobQueue | null;
  config?: Partial<ServiceConfig>;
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
  themes: ThemeService;
}

export function createServices(deps: ServiceDeps): Services {
  const context: ServiceContext = {
    repo: deps.repo,
    renderer: deps.renderer,
    hooks: deps.hooks ?? new HookBus(),
    clock: deps.clock ?? systemClock,
    blobs: deps.blobs ?? null,
    jobs: deps.jobs ?? null,
    config: { ...defaultServiceConfig, ...deps.config },
  };
  return {
    context,
    blogs: new BlogService(context),
    posts: new PostService(context),
    revisions: new RevisionService(context),
    settings: new SettingsService(context),
    assets: new AssetService(context),
    public: new PublicService(context),
    site: new SiteService(context),
    themes: new ThemeService(context),
  };
}

export * from './asset-service.ts';
export * from './blog-service.ts';
export * from './context.ts';
export * from './permissions.ts';
export * from './post-service.ts';
export * from './public-service.ts';
export * from './revision-service.ts';
export * from './settings-service.ts';
