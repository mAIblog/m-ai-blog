import type { JobMessage } from '@m-ai-blog/core';
import type { ServerEnv } from './env.ts';
import { buildServices, type ServiceOptions } from './services.ts';

export async function handleQueue(
  batch: MessageBatch<JobMessage>,
  env: ServerEnv,
  options: ServiceOptions = {},
): Promise<void> {
  const services = buildServices(env, options);
  for (const message of batch.messages) {
    const job = message.body;
    try {
      if (job.type === 'post.publish') {
        const outcome = await services.posts.executePublish(job);
        if (outcome.status === 'not_due') {
          // Queue delays are capped (12h); re-enqueue instead of retrying so retries are not consumed.
          await env.JOBS.send(job, {
            delaySeconds: Math.min(outcome.remainingSeconds, 12 * 60 * 60),
          });
        } else if (outcome.status === 'skipped') {
          console.info('publish skipped', job.postId, outcome.reason);
        }
      } else {
        console.warn('unhandled job', job.type);
      }
      message.ack();
    } catch (error) {
      console.error('job failed', job.type, error);
      message.retry();
    }
  }
}
