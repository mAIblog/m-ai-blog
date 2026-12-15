import type { AgentPolicyRecord } from '../repository.ts';

/** Upper bound of every publish grace period (agent policy and instance setting): 7 days. */
export const MAX_GRACE_MINUTES = 7 * 24 * 60;

export const DEFAULT_AGENT_POLICY: Omit<AgentPolicyRecord, 'blogId' | 'updatedAt'> = {
  autoPublishEnabled: false,
  dailyLimit: 3,
  allowedTopics: null,
  allowedClientIds: null,
  graceMinutes: 10,
  agentSitePublish: 'after_grace',
  allowAgentExpedite: false,
  dailyDraftLimit: null,
  dailyReviewLimit: null,
  dailyUploadLimit: null,
  dailyImportLimit: null,
};

export type AgentPolicyRule = 'disabled' | 'client' | 'daily_limit' | 'topics';

export type AgentPolicyDecision =
  | { allowed: true }
  | { allowed: false; rule: AgentPolicyRule; message: string };

const normalize = (topic: string): string => topic.trim().toLowerCase();

/** Topics of a revision frontmatter ({ topics: string[] }); anything else counts as none. */
export function topicsOf(frontmatter: unknown): string[] {
  if (typeof frontmatter !== 'object' || frontmatter === null) return [];
  const topics = (frontmatter as { topics?: unknown }).topics;
  return Array.isArray(topics) ? topics.filter((t): t is string => typeof t === 'string') : [];
}

/**
 * Server-side gate for agent publishing (design §5): the blog must opt in, the daily quota
 * must not be used up and, when a topic allow-list is set, every topic must be on it.
 */
export function evaluateAgentPolicy(
  policy: Omit<AgentPolicyRecord, 'blogId' | 'updatedAt'>,
  input: { clientId: string; topics: string[]; publishedInLast24h: number },
): AgentPolicyDecision {
  if (!policy.autoPublishEnabled) {
    return { allowed: false, rule: 'disabled', message: 'auto publishing by agents is disabled' };
  }
  if (policy.allowedClientIds && !policy.allowedClientIds.includes(input.clientId)) {
    return { allowed: false, rule: 'client', message: 'this agent is not allowed to publish' };
  }
  if (input.publishedInLast24h >= policy.dailyLimit) {
    return {
      allowed: false,
      rule: 'daily_limit',
      message: `daily limit reached (${policy.dailyLimit} per 24h)`,
    };
  }
  const allowed = (policy.allowedTopics ?? []).map(normalize).filter(Boolean);
  if (allowed.length > 0) {
    const topics = input.topics.map(normalize).filter(Boolean);
    const outside = topics.filter((t) => !allowed.includes(t));
    if (topics.length === 0 || outside.length > 0) {
      return {
        allowed: false,
        rule: 'topics',
        message:
          topics.length === 0
            ? 'the post has no topics; allowed topics are required'
            : `topics not allowed for agents: ${outside.join(', ')}`,
      };
    }
  }
  return { allowed: true };
}
