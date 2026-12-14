import { integer } from 'drizzle-orm/sqlite-core';

export const boolean = () => integer({ mode: 'boolean' });
