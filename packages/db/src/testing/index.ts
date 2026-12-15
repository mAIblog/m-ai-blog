// Shims must reach consumers (server tests) that compile without @types/node.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./node-shims.d.ts" />
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import * as schema from '../schema/index.ts';
import type { AnyDatabase } from '../repository.ts';

const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url);

export interface TestDatabase {
  db: AnyDatabase;
  sqlite: DatabaseSync;
  close(): void;
}

/**
 * In-memory SQLite (node:sqlite) with every migration applied, exposed through Drizzle's
 * sqlite-proxy driver so the same async query path as D1 is exercised.
 */
export function createTestDatabase(): TestDatabase {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .toSorted();
  for (const name of files) {
    const text = readFileSync(new URL(name, MIGRATIONS_DIR), 'utf8');
    for (const statement of text.split('--> statement-breakpoint')) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }

  const execute = (query: string, params: unknown[], method: 'run' | 'all' | 'values' | 'get') => {
    const stmt = sqlite.prepare(query);
    if (method === 'run') {
      stmt.run(...params);
      return { rows: [] };
    }
    stmt.setReturnArrays(true);
    if (method === 'get') return { rows: stmt.get(...params) as unknown[] };
    return { rows: stmt.all(...params) };
  };
  // drizzle-orm 0.45 only reads `casing` from the third argument, so pass a batch callback too.
  const db = drizzle(
    async (query, params, method) => execute(query, params, method),
    // Like a D1 batch: one transaction, rolled back when a statement fails.
    async (queries) => {
      sqlite.exec('BEGIN');
      try {
        const results = queries.map((q) => execute(q.sql, q.params, q.method));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    { schema, casing: 'snake_case' },
  );
  return { db, sqlite, close: () => sqlite.close() };
}

/** Inserts a Better Auth user row directly (tests only). */
export function insertTestUser(
  sqlite: DatabaseSync,
  user: { id: string; name?: string; email?: string; role?: 'admin' | 'member' },
): void {
  sqlite
    .prepare('INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)')
    .run(
      user.id,
      user.name ?? user.id,
      user.email ?? `${user.id}@example.test`,
      user.role ?? 'member',
    );
}
