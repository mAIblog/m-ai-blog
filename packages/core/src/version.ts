/**
 * The mAIblog product version (Semantic Versioning). One version for the whole product: the
 * root package.json, apps/* and packages/* carry the same value, and packages/server/src/version.test.ts keeps them
 * in sync. Plugins keep their own versions.
 */
export const MAIBLOG_VERSION = '0.4.2';

export const MAIBLOG_REPOSITORY_URL = 'https://github.com/mAIblog/m-ai-blog';
export const MAIBLOG_HOMEPAGE_URL = 'https://maiblog.dev';

/** The GitHub release page of a version (tag `v<version>`). */
export function releaseUrlOf(version: string = MAIBLOG_VERSION): string {
  return `${MAIBLOG_REPOSITORY_URL}/releases/tag/v${version}`;
}
