'use client';

import type { FenceRenderer } from '@m-ai-blog/markdown';
import { createContext, useContext } from 'react';
import { CLIENT_FENCE_PLUGINS, type ClientFencePlugin } from './fence-plugins.ts';

/** Enabled plugins with a browser fence renderer; set by the dashboard layout. */
export const FencePluginsContext = createContext<readonly ClientFencePlugin[]>([]);

export const useFencePlugins = (): readonly ClientFencePlugin[] => useContext(FencePluginsContext);

const loaders: Record<ClientFencePlugin, () => Promise<FenceRenderer[]>> = {
  kumihimo: () => import('@m-ai-blog/plugin-kumihimo/fences').then((m) => m.kumihimoFences),
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The renderers of the enabled plugins whose languages appear as a fence in the source.
 * The renderer code (kumihimo's layout engine is large) is fetched only then.
 */
export async function fenceRenderersFor(
  source: string,
  enabled: readonly ClientFencePlugin[],
): Promise<FenceRenderer[]> {
  const wanted = CLIENT_FENCE_PLUGINS.filter(
    ({ plugin, langs }) =>
      enabled.includes(plugin) &&
      new RegExp(`^ {0,3}(\`{3,}|~{3,})[ \\t]*(${langs.map(escapeRe).join('|')})\\b`, 'im').test(
        source,
      ),
  );
  const lists = await Promise.all(wanted.map(({ plugin }) => loaders[plugin]()));
  return lists.flat();
}
