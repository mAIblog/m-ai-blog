import {
  GATE_RETRY_SECONDS,
  MAX_QUEUE_DELAY_SECONDS,
  type EmailPort,
  type JobMessage,
} from '@m-ai-blog/core';
import {
  CONTACT_MAX_ATTEMPTS,
  contactRetryDelaySeconds,
  deliverContact,
} from './contact-delivery.ts';
import { contactMailerFor } from './email.ts';
import type { ServerEnv } from './env.ts';
import {
  buildServices,
  canonicalOrigin,
  pluginRuntimeOf,
  type ServiceOptions,
} from './services.ts';

export async function handleQueue(
  batch: MessageBatch<JobMessage>,
  env: ServerEnv,
  options: ServiceOptions & {
    services?: (env: ServerEnv) => ReturnType<typeof buildServices>;
    /** Overrides how contact messages are emailed / posted (tests). */
    contact?: { mailer?: EmailPort; fetch?: typeof fetch };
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
            delaySeconds: Math.min(outcome.remainingSeconds, MAX_QUEUE_DELAY_SECONDS),
          });
        } else if (outcome.status === 'blocked') {
          console.info('publish blocked by a gate', job.postId, outcome.reason);
          await env.JOBS.send(job, { delaySeconds: GATE_RETRY_SECONDS });
        } else if (outcome.status === 'skipped') {
          console.info('publish skipped', job.postId, outcome.reason);
        }
      } else if (job.type === 'post.federate') {
        const outcome = await services.posts.executeFederate(job);
        if (outcome.status === 'not_due') {
          await env.JOBS.send(job, {
            delaySeconds: Math.min(outcome.remainingSeconds, MAX_QUEUE_DELAY_SECONDS),
          });
        } else if (outcome.status === 'skipped') {
          console.info('delivery skipped', job.postId, outcome.reason);
        }
      } else if (job.type === 'contact.deliver') {
        const outcome = await deliverContact(services, job, {
          mailer: options.contact?.mailer ?? contactMailerFor(env),
          fetch: options.contact?.fetch,
          origin: canonicalOrigin(env),
        });
        if (outcome.failed.length > 0) {
          const attempt = (job.attempt ?? 1) + 1;
          if (attempt <= CONTACT_MAX_ATTEMPTS) {
            // Only what failed goes again, so recipients that got the message do not get it twice.
            await env.JOBS.send(
              { ...job, pending: outcome.failed, attempt },
              { delaySeconds: contactRetryDelaySeconds(attempt - 1) },
            );
          } else {
            console.error('contact delivery gave up', job.form.kind, outcome.failed.length);
          }
        }
        console.info('contact delivered', job.form.kind, {
          delivered: outcome.delivered.length,
          failed: outcome.failed.length,
          skipped: outcome.skipped,
        });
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
