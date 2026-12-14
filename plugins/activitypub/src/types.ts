import type { PluginContext } from '@m-ai-blog/plugin-sdk';
import type { ApSettings } from './settings.ts';
import type { ApStore } from './store.ts';

/** Fedify context data: everything dispatchers and listeners need. */
export interface ApData {
  plugin: PluginContext<ApSettings>;
  store: ApStore;
  /** Local development only (FEDERATION_ALLOW_PRIVATE_ADDRESS): peers on private addresses. */
  allowPrivateAddress?: boolean;
}

export const repoOf = (data: ApData) => data.plugin.services.context.repo;
