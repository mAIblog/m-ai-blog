import { DomainError } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { Services } from '../services/index.ts';
import type { AgentQuotaKind } from './quota.ts';
import type { AgentGrantProps, AgentScope } from './scopes.ts';

/** MCP tool annotations (hints for clients; never trusted for authorization). */
export interface AgentToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface AgentToolContext {
  principal: Extract<Principal, { via: 'agent' }>;
  grant: AgentGrantProps;
  services: Services;
  /** Public origin of this instance (for absolute URLs). */
  origin: string;
  /** Throws unless the token was granted access to the blog. */
  assertBlog(blogId: string): void;
  /**
   * Read-only early answer: throws a rate_limited error when `amount` (default 1) more
   * operations of `kind` would already exceed the daily agent quota of the user or the blog
   * (design §5.1). It counts nothing. The quotas are enforced (atomically) by the services that
   * create things (PostService.createDraft / requestReview / agentPublish / agentDeliverNow,
   * AssetService uploads, the Zenn import), so a tool that goes through them is counted
   * without calling this; call it only to refuse before expensive work of your own.
   */
  checkQuota(kind: AgentQuotaKind, blogId: string, amount?: number): Promise<void>;
}

/**
 * A tool exposed over MCP. `inputSchema` must be a Standard Schema with JSON Schema support
 * (a zod v4 object); the MCP layer validates arguments before `handler` runs. The handler's
 * return value is serialized as JSON.
 */
export interface AgentToolDefinition<Input = never> {
  name: string;
  title?: string;
  description: string;
  requiredScope: AgentScope;
  annotations?: AgentToolAnnotations;
  inputSchema: unknown;
  /** Set when the result echoes user- or third-party-authored text. */
  returnsUntrustedContent?: boolean;
  handler(input: Input, ctx: AgentToolContext): Promise<unknown>;
}

// oxlint-disable-next-line typescript/no-explicit-any
export type AnyAgentTool = AgentToolDefinition<any>;

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** Registry plugins use to add MCP tools (design §6 `mcp:registerTools`). */
export class AgentToolRegistry {
  readonly #tools = new Map<string, AnyAgentTool>();

  register<Input>(tool: AgentToolDefinition<Input>): this {
    if (!TOOL_NAME.test(tool.name)) {
      throw new DomainError('validation', `invalid tool name: ${tool.name}`);
    }
    if (this.#tools.has(tool.name)) {
      throw new DomainError('conflict', `tool already registered: ${tool.name}`);
    }
    this.#tools.set(tool.name, tool as AnyAgentTool);
    return this;
  }

  list(): AnyAgentTool[] {
    return [...this.#tools.values()];
  }

  get(name: string): AnyAgentTool | undefined {
    return this.#tools.get(name);
  }
}
