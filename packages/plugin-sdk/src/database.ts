import type { PluginDatabase, PluginMigration } from './types.ts';

/** PluginDatabase on a D1 binding. */
export function d1PluginDatabase(d1: D1Database): PluginDatabase {
  const prepare = (sql: string, params: unknown[] = []) => {
    const statement = d1.prepare(sql);
    return params.length > 0 ? statement.bind(...params) : statement;
  };
  return {
    async run(sql, params) {
      const result = await prepare(sql, params).run();
      return { changes: result.meta?.changes ?? 0 };
    },
    async all<T>(sql: string, params?: unknown[]) {
      const result = await prepare(sql, params).all<T>();
      return result.results;
    },
    async first<T>(sql: string, params?: unknown[]) {
      return prepare(sql, params).first<T>();
    },
  };
}

const BOOTSTRAP = [
  `CREATE TABLE IF NOT EXISTS plugin_state (
    name TEXT PRIMARY KEY NOT NULL,
    enabled INTEGER,
    settings_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS plugin_migrations (
    plugin TEXT NOT NULL,
    id TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (plugin, id)
  )`,
];

/**
 * Creates the plugin runtime's own tables and applies pending plugin migrations.
 * Plugin tables live outside the Drizzle migrations of packages/db on purpose: they belong
 * to the plugin and are created at first use.
 */
export async function applyPluginMigrations(
  db: PluginDatabase,
  plugins: Array<{ name: string; migrations?: PluginMigration[] }>,
): Promise<string[]> {
  for (const statement of BOOTSTRAP) await db.run(statement);
  const applied = new Set(
    (await db.all<{ plugin: string; id: string }>('SELECT plugin, id FROM plugin_migrations')).map(
      (row) => `${row.plugin}:${row.id}`,
    ),
  );
  const done: string[] = [];
  for (const plugin of plugins) {
    for (const migration of plugin.migrations ?? []) {
      const key = `${plugin.name}:${migration.id}`;
      if (applied.has(key)) continue;
      for (const statement of migration.statements) await db.run(statement);
      // OR IGNORE: another isolate may have applied the same migration concurrently.
      await db.run(
        'INSERT OR IGNORE INTO plugin_migrations (plugin, id, applied_at) VALUES (?, ?, ?)',
        [plugin.name, migration.id, Date.now()],
      );
      done.push(key);
    }
  }
  return done;
}
