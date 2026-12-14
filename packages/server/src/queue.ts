import type { JobMessage } from '@m-ai-blog/core';
import type { ServerEnv } from './env.ts';
import { buildServices, pluginRuntimeOf, type ServiceOptions } from './services.ts';

/** Minutes before a publish vetoed by a post:beforePublish gate is tried again. */
const GATE_RETRY_SECONDS = 5 * 60;

export async function handleQueue(
  batch: MessageBatch<JobMessage>,
  env: ServerEnv,
  options: ServiceOptions & {
    services?: (env: ServerEnv) => ReturnType<typeof buildServices>;
  } = {},
): Promise<void> {
  const services = options.services ? options.services(env) : buildServices(env, options);
  const plugins = pluginRuntimeOf(services);
  // Queues owned by a plugin (e.g. the federation queue) carry the plugin's own messages.
  if (plugins?.host.handlesQueue(batch.queue)) {
    await plugins.handleQueue(batch);
    return;
  }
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
        } else if (outcome.status === 'blocked') {
          console.info('publish blocked by a gate', job.postId, outcome.reason);
          await env.JOBS.send(job, { delaySeconds: GATE_RETRY_SECONDS });
        } else if (outcome.status === 'skipped') {
          console.info('publish skipped', job.postId, outcome.reason);
        }
      } else if (job.type === 'plugin.job') {
        if (plugins) await plugins.runJob(job);
        else console.warn('plugin job without plugins', job.plugin, job.job);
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
