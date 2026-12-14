import { drizzle } from 'drizzle-orm/d1';
import * as schema from './schema/index.ts';

export { schema };

export const createDb = (d1: D1Database) => drizzle(d1, { schema, casing: 'snake_case' });

export type Database = ReturnType<typeof createDb>;

export { createRepository, type AnyDatabase } from './repository.ts';
