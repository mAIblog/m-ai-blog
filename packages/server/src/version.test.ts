import { MAIBLOG_VERSION, releaseUrlOf } from '@m-ai-blog/core';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';

const root = new URL('../../../', import.meta.url);
const versionOf = (path: string): unknown =>
  (JSON.parse(readFileSync(new URL(path, root), 'utf8')) as { version?: unknown }).version;

// Lives here rather than in packages/core, whose tsconfig has no Node types.
describe('MAIBLOG_VERSION', () => {
  it('is a semantic version', () => {
    expect(MAIBLOG_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  });

  it('matches the root package.json', () => {
    expect(versionOf('package.json')).toBe(MAIBLOG_VERSION);
  });

  it('matches every app and package (plugins keep their own versions)', () => {
    for (const dir of ['apps', 'packages']) {
      const names = readdirSync(new URL(`${dir}/`, root)).filter((name) => !name.startsWith('.'));
      for (const name of names) {
        expect(versionOf(`${dir}/${name}/package.json`), `${dir}/${name}`).toBe(MAIBLOG_VERSION);
      }
    }
  });

  it('links to the release of the version', () => {
    expect(releaseUrlOf()).toBe(
      `https://github.com/mAIblog/m-ai-blog/releases/tag/v${MAIBLOG_VERSION}`,
    );
  });
});
