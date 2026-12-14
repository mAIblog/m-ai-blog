import type { Id } from './domain.ts';

/**
 * Who performs an operation. `session` is a human signed in to the web UI;
 * `agent` is an MCP / API token acting on behalf of `userId`.
 */
export type Principal =
  | { via: 'session'; userId: Id }
  | { via: 'agent'; userId: Id; agentClientId: string };

export const sessionPrincipal = (userId: Id): Principal => ({ via: 'session', userId });

export const agentPrincipal = (userId: Id, agentClientId: string): Principal => ({
  via: 'agent',
  userId,
  agentClientId,
});

export const agentClientIdOf = (principal: Principal): string | null =>
  principal.via === 'agent' ? principal.agentClientId : null;
