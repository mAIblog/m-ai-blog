import type { Id } from './domain.ts';

/**
 * Who performs an operation. `session` is a human signed in to the web UI;
 * `agent` is an MCP / API token acting on behalf of `userId`.
 */
export type Principal =
  | { via: 'session'; userId: Id }
  | {
      via: 'agent';
      userId: Id;
      agentClientId: string;
      /**
       * Set for work a background batch does for the agent (e.g. 'zenn_import' creating its
       * drafts). Recorded in the audit metadata; such rows do not count as separate agent
       * operations in the daily quotas (the batch itself does).
       */
      batch?: string;
    };

export const sessionPrincipal = (userId: Id): Principal => ({ via: 'session', userId });

export const agentPrincipal = (
  userId: Id,
  agentClientId: string,
  options: { batch?: string } = {},
): Principal => ({
  via: 'agent',
  userId,
  agentClientId,
  ...(options.batch && { batch: options.batch }),
});

export const agentClientIdOf = (principal: Principal): string | null =>
  principal.via === 'agent' ? principal.agentClientId : null;
