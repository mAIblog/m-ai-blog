import { describe, expect, it } from 'vite-plus/test';
import { bootstrapTokenMatches } from './bootstrap-token.ts';

describe('bootstrapTokenMatches', () => {
  it('accepts only the exact token', async () => {
    expect(await bootstrapTokenMatches('s3cret-token', 's3cret-token')).toBe(true);
    expect(await bootstrapTokenMatches('s3cret-toke', 's3cret-token')).toBe(false);
    expect(await bootstrapTokenMatches('s3cret-token!', 's3cret-token')).toBe(false);
    expect(await bootstrapTokenMatches('S3cret-token', 's3cret-token')).toBe(false);
  });

  it('never matches when either side is missing', async () => {
    expect(await bootstrapTokenMatches(null, 'x')).toBe(false);
    expect(await bootstrapTokenMatches('', 'x')).toBe(false);
    expect(await bootstrapTokenMatches('x', null)).toBe(false);
    expect(await bootstrapTokenMatches('', '')).toBe(false);
  });
});
