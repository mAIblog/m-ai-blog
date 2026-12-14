import type { HookBus } from '../hooks.ts';
import type { BlobStore, Clock, JobQueue, Renderer } from '../ports.ts';
import type { Repository } from '../repository.ts';

export const DEFAULT_UPLOAD_MIMES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
] as const;

export interface ServiceConfig {
  /** 'queue' sends a delayed job; 'immediate' publishes inline right after approval (dev). */
  publishMode: 'queue' | 'immediate';
  maxUploadBytes: number;
  uploadTokenTtlSeconds: number;
  allowedUploadMimes: readonly string[];
}

export const defaultServiceConfig: ServiceConfig = {
  publishMode: 'queue',
  maxUploadBytes: 10 * 1024 * 1024,
  uploadTokenTtlSeconds: 15 * 60,
  allowedUploadMimes: DEFAULT_UPLOAD_MIMES,
};

export interface ServiceContext {
  repo: Repository;
  renderer: Renderer;
  hooks: HookBus;
  clock: Clock;
  blobs: BlobStore | null;
  jobs: JobQueue | null;
  config: ServiceConfig;
}
