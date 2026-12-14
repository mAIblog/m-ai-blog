import type { PluginDatabase } from './types.ts';

/** The slice of node:sqlite's DatabaseSync the adapter needs. */
export interface SqliteLike {
  prepare(sql: string): {
    run(...params: never[]): { changes: number | bigint };
    all(...params: never[]): unknown[];
    get(...params: never[]): unknown;
  };
}

const bind = (params: unknown[] = []): never[] =>
  params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : (p ?? null))) as never[];

/** PluginDatabase on node:sqlite (tests). */
export function sqlitePluginDatabase(sqlite: SqliteLike): PluginDatabase {
  return {
    async run(sql, params) {
      const result = sqlite.prepare(sql).run(...bind(params));
      return { changes: Number(result.changes) };
    },
    async all<T>(sql: string, params?: unknown[]) {
      return sqlite.prepare(sql).all(...bind(params)) as T[];
    },
    async first<T>(sql: string, params?: unknown[]) {
      return (sqlite.prepare(sql).get(...bind(params)) as T | undefined) ?? null;
    },
  };
}
