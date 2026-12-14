import { applySuggestion, locateText } from '../agent/apply-suggestion.ts';
import type { Id, SuggestionStatus } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import { agentClientIdOf, type Principal } from '../principal.ts';
import type { BlogRecord, PostRecord, RevisionRecord, SuggestionRecord } from '../repository.ts';
import { audit } from './audit.ts';
import type { ServiceContext } from './context.ts';
import {
  assertCanWritePost,
  getBlogAccess,
  loadBlog,
  requireSessionPrincipal,
} from './permissions.ts';
import type { DelegateActor, PostService, PostWithRevision } from './post-service.ts';

export const MAX_SUGGESTIONS_PER_CALL = 50;
const MAX_REPLACEMENT_LENGTH = 100_000;

export type SuggestionInput =
  | { rangeStart: number; rangeEnd: number; replacement: string; comment?: string | null }
  | { originalText: string; occurrence?: number; replacement: string; comment?: string | null };

export interface AcceptResult extends PostWithRevision {
  suggestion: SuggestionRecord;
}

/** Edit suggestions (range + replacement) on a revision; accepting one creates a new revision. */
export class SuggestionService {
  readonly #ctx: ServiceContext;
  readonly #posts: PostService;

  constructor(ctx: ServiceContext, posts: PostService) {
    this.#ctx = ctx;
    this.#posts = posts;
  }

  async create(
    principal: Principal,
    revisionId: Id,
    items: SuggestionInput[],
  ): Promise<SuggestionRecord[]> {
    const { repo } = this.#ctx;
    if (items.length === 0 || items.length > MAX_SUGGESTIONS_PER_CALL) {
      throw new DomainError('validation', `1..${MAX_SUGGESTIONS_PER_CALL} suggestions per call`);
    }
    const { revision, post, blog } = await this.#loadRevision(revisionId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    return this.#insert({ revision, post, blog }, items, { principal });
  }

  /** Suggestions by a member of a remote org under an edit grant (design §7.2). */
  async delegatedCreate(
    delegate: DelegateActor,
    revisionId: Id,
    items: SuggestionInput[],
  ): Promise<SuggestionRecord[]> {
    if (items.length === 0 || items.length > MAX_SUGGESTIONS_PER_CALL) {
      throw new DomainError('validation', `1..${MAX_SUGGESTIONS_PER_CALL} suggestions per call`);
    }
    return this.#insert(await this.#loadRevision(revisionId), items, { principal: null, delegate });
  }

  async #insert(
    target: { revision: RevisionRecord; post: PostRecord; blog: BlogRecord },
    items: SuggestionInput[],
    by: { principal: Principal | null; delegate?: DelegateActor },
  ): Promise<SuggestionRecord[]> {
    const { repo } = this.#ctx;
    const { revision, post, blog } = target;
    const { principal, delegate } = by;
    const body = revision.bodyMd;
    const rows = items.map((item, index) => {
      const range =
        'originalText' in item
          ? locateText(body, item.originalText, item.occurrence)
          : { rangeStart: item.rangeStart, rangeEnd: item.rangeEnd };
      if (
        !Number.isInteger(range.rangeStart) ||
        !Number.isInteger(range.rangeEnd) ||
        range.rangeStart < 0 ||
        range.rangeStart > range.rangeEnd ||
        range.rangeEnd > body.length
      ) {
        throw new DomainError('validation', `suggestion ${index}: range is outside the body`, {
          bodyLength: body.length,
        });
      }
      if (item.replacement.length > MAX_REPLACEMENT_LENGTH) {
        throw new DomainError('validation', `suggestion ${index}: replacement is too long`);
      }
      const originalText = body.slice(range.rangeStart, range.rangeEnd);
      if (originalText === item.replacement) {
        throw new DomainError('validation', `suggestion ${index}: replacement changes nothing`);
      }
      return {
        blogId: blog.id,
        revisionId: revision.id,
        ...range,
        originalText,
        replacement: item.replacement,
        comment: item.comment ?? null,
        authorKind: principal?.via === 'agent' ? ('agent' as const) : ('human' as const),
        authorUserId: principal?.userId ?? null,
        agentClientId: principal ? agentClientIdOf(principal) : null,
      };
    });
    const created = await repo.insertSuggestions(rows);
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: delegate ? 'suggestion.delegated_create' : 'suggestion.create',
      targetType: 'post',
      targetId: post.id,
      revisionId: revision.id,
      revisionHash: revision.contentHash,
      ...(delegate && {
        actorUserId: null,
        actorUri: delegate.actorUri,
        grantId: delegate.grantId,
      }),
      metadata: {
        count: created.length,
        ...(delegate && { orgActorUri: delegate.orgActorUri }),
      },
    });
    return created;
  }

  async list(
    principal: Principal,
    postId: Id,
    status?: SuggestionStatus,
  ): Promise<SuggestionRecord[]> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('post');
    return repo.listSuggestions(post.id, status);
  }

  /** Human review only: applies the suggestion to the current head as a new revision. */
  async accept(principal: Principal, suggestionId: Id): Promise<AcceptResult> {
    requireSessionPrincipal(principal, 'accepting suggestions');
    const { repo, clock } = this.#ctx;
    const { suggestion, post, blog } = await this.#loadOpen(suggestionId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    const head = post.headRevisionId ? await repo.getRevision(post.headRevisionId) : null;
    if (!head) throw notFound('revision');
    const bodyMd = applySuggestion(head.bodyMd, suggestion, {
      sameRevision: head.id === suggestion.revisionId,
    });
    const result = await this.#posts.updateDraft(
      principal,
      post.id,
      { baseRevisionId: head.id, bodyMd },
      { assistedBy: suggestion.agentClientId },
    );
    const resolved = await repo.resolveSuggestion(suggestion.id, {
      status: 'accepted',
      resolvedByUserId: principal.userId,
      resolvedAt: clock.now(),
      appliedRevisionId: result.revision.id,
    });
    if (!resolved) throw new DomainError('conflict', 'suggestion was resolved concurrently');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'suggestion.accept',
      targetType: 'suggestion',
      targetId: suggestion.id,
      revisionId: result.revision.id,
      revisionHash: result.revision.contentHash,
      metadata: suggestion.agentClientId ? { suggestedBy: suggestion.agentClientId } : null,
    });
    return { post: result.post, revision: result.revision, suggestion: resolved };
  }

  async reject(principal: Principal, suggestionId: Id): Promise<SuggestionRecord> {
    requireSessionPrincipal(principal, 'rejecting suggestions');
    const { repo, clock } = this.#ctx;
    const { suggestion, post, blog } = await this.#loadOpen(suggestionId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    assertCanWritePost(access, post, principal);
    const resolved = await repo.resolveSuggestion(suggestion.id, {
      status: 'rejected',
      resolvedByUserId: principal.userId,
      resolvedAt: clock.now(),
    });
    if (!resolved) throw new DomainError('conflict', 'suggestion was resolved concurrently');
    await audit(this.#ctx, principal, {
      blogId: blog.id,
      action: 'suggestion.reject',
      targetType: 'suggestion',
      targetId: suggestion.id,
    });
    return resolved;
  }

  async #loadRevision(
    revisionId: Id,
  ): Promise<{ revision: RevisionRecord; post: PostRecord; blog: BlogRecord }> {
    const { repo } = this.#ctx;
    const revision = await repo.getRevision(revisionId);
    if (!revision) throw notFound('revision');
    const post = await repo.getPost(revision.postId);
    if (!post || post.deletedAt) throw notFound('post');
    return { revision, post, blog: await loadBlog(repo, post.blogId) };
  }

  async #loadOpen(
    suggestionId: Id,
  ): Promise<{ suggestion: SuggestionRecord; post: PostRecord; blog: BlogRecord }> {
    const suggestion = await this.#ctx.repo.getSuggestion(suggestionId);
    if (!suggestion) throw notFound('suggestion');
    if (suggestion.status !== 'open') {
      throw new DomainError('invalid_state', `suggestion is already ${suggestion.status}`);
    }
    const { post, blog } = await this.#loadRevision(suggestion.revisionId);
    return { suggestion, post, blog };
  }
}
