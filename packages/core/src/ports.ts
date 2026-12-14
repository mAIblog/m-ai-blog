// Database access goes through Drizzle (packages/db); only non-DB infrastructure is abstracted here.

export interface BlobObject {
  key: string;
  size: number;
  contentType: string | null;
  body: ReadableStream<Uint8Array>;
}

export interface BlobPutOptions {
  contentType?: string;
}

export interface BlobHead {
  key: string;
  size: number;
  contentType: string | null;
}

export interface BlobStore {
  put(
    key: string,
    body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: BlobPutOptions,
  ): Promise<void>;
  get(key: string): Promise<BlobObject | null>;
  head(key: string): Promise<BlobHead | null>;
  delete(key: string): Promise<void>;
}

export type JobMessage =
  | { type: 'post.publish'; postId: string; revisionId: string }
  | { type: 'federation.deliver'; activityId: string; inbox: string };

export interface JobQueue<T = JobMessage> {
  send(message: T, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: T[]): Promise<void>;
}

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface RenderWarning {
  code: string;
  message: string;
  line?: number;
}

export interface RenderResult {
  html: string;
  excerpt: string;
  warnings?: RenderWarning[];
}

/** Markdown -> HTML. Implemented by packages/markdown; injected by the server. */
export interface Renderer {
  render(markdown: string): Promise<RenderResult>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
