/** OAuth scopes an agent (MCP client) can be granted. */
export const AGENT_SCOPES = [
  'posts:read',
  'drafts:write',
  'assets:write',
  'review:request',
  'posts:publish',
  'posts:expedite',
] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number];

/** posts:publish and posts:expedite are never pre-selected on the consent screen. */
export const DEFAULT_AGENT_SCOPES: readonly AgentScope[] = [
  'posts:read',
  'drafts:write',
  'assets:write',
  'review:request',
];

export const isAgentScope = (value: string): value is AgentScope =>
  (AGENT_SCOPES as readonly string[]).includes(value);

/** Grant props stored with the OAuth grant and handed to the MCP handler. */
export interface AgentGrantProps {
  userId: string;
  clientId: string;
  blogIds: string[];
  scopes: AgentScope[];
}

export function parseAgentGrantProps(value: unknown): AgentGrantProps | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const strings = (x: unknown): string[] | null =>
    Array.isArray(x) && x.every((s) => typeof s === 'string') ? (x as string[]) : null;
  const blogIds = strings(v.blogIds);
  const scopes = strings(v.scopes);
  if (typeof v.userId !== 'string' || !v.userId) return null;
  if (typeof v.clientId !== 'string' || !v.clientId) return null;
  if (!blogIds || !scopes) return null;
  return {
    userId: v.userId,
    clientId: v.clientId,
    blogIds,
    scopes: scopes.filter(isAgentScope),
  };
}
