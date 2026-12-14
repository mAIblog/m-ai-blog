// Shared by the Worker entry and the RSC pages, so both see the same plugin-bound services.
import type { Services } from '@m-ai-blog/core';
import { buildServices, type ServerEnv } from '@m-ai-blog/server';
import config from '../../mai.config.ts';

export const plugins = config.plugins;

const cache = new WeakMap<object, Services>();

export function servicesFor(env: ServerEnv): Services {
  let services = cache.get(env);
  if (!services) {
    services = buildServices(env, { plugins });
    cache.set(env, services);
  }
  return services;
}
