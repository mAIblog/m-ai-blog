import type { z } from 'zod';
import type { AnyPlugin, MaiConfig, PluginDefinition } from './types.ts';

const NAME = /^[a-z][a-z0-9-]{1,47}$/;

/** Declares a native (build-time, trusted) plugin. */
export function definePlugin<Schema extends z.ZodType = z.ZodType<Record<string, never>>>(
  definition: PluginDefinition<Schema>,
): PluginDefinition<Schema> {
  if (!NAME.test(definition.name)) {
    throw new Error(`invalid plugin name: ${definition.name}`);
  }
  const ids = new Set<string>();
  for (const migration of definition.migrations ?? []) {
    if (ids.has(migration.id)) {
      throw new Error(`duplicate migration id in ${definition.name}: ${migration.id}`);
    }
    ids.add(migration.id);
  }
  return definition;
}

/** mai.config.ts: the plugins built into this deployment. */
export function defineConfig(config: MaiConfig): MaiConfig {
  const names = new Set<string>();
  for (const plugin of config.plugins as AnyPlugin[]) {
    if (names.has(plugin.name)) throw new Error(`plugin listed twice: ${plugin.name}`);
    names.add(plugin.name);
  }
  return config;
}
