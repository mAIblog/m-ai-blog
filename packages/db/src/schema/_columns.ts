import { sql } from 'drizzle-orm';
import { integer, text } from 'drizzle-orm/sqlite-core';
import { REVISION_DISPLAY_LEVELS } from '@m-ai-blog/core';

export const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const id = () =>
  text()
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

export const createdAt = () => integer({ mode: 'timestamp_ms' }).notNull().default(nowMs);

export const updatedAt = () =>
  integer({ mode: 'timestamp_ms' })
    .notNull()
    .default(nowMs)
    .$onUpdate(() => new Date());

export const timestampMs = () => integer({ mode: 'timestamp_ms' });

export const revisionDisplayLevel = () => text({ enum: REVISION_DISPLAY_LEVELS });
