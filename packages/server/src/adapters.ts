import type {
  BlobHead,
  BlobObject,
  BlobPutOptions,
  BlobStore,
  JobMessage,
  JobQueue,
} from '@m-ai-blog/core';

export function r2BlobStore(bucket: R2Bucket): BlobStore {
  return {
    async put(key, body, options?: BlobPutOptions) {
      await bucket.put(key, body, {
        httpMetadata: options?.contentType ? { contentType: options.contentType } : undefined,
      });
    },
    async get(key): Promise<BlobObject | null> {
      const object = await bucket.get(key);
      if (!object) return null;
      return {
        key: object.key,
        size: object.size,
        contentType: object.httpMetadata?.contentType ?? null,
        body: object.body,
      };
    },
    async head(key): Promise<BlobHead | null> {
      const object = await bucket.head(key);
      if (!object) return null;
      return {
        key: object.key,
        size: object.size,
        contentType: object.httpMetadata?.contentType ?? null,
      };
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

export function cloudflareJobQueue(queue: Queue<JobMessage>): JobQueue {
  return {
    async send(message, options) {
      await queue.send(
        message,
        options?.delaySeconds ? { delaySeconds: options.delaySeconds } : {},
      );
    },
    async sendBatch(messages) {
      await queue.sendBatch(messages.map((body) => ({ body })));
    },
  };
}
