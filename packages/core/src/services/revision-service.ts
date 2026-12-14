import { diffChars, diffLines, type Change } from 'diff';
import type { Id } from '../domain.ts';
import { DomainError, notFound } from '../errors.ts';
import type { Principal } from '../principal.ts';
import type { BlogRecord, PostRecord, Repository, RevisionRecord } from '../repository.ts';
import {
  compareRevisionDisplayLevels,
  resolveRevisionDisplay,
  type ResolvedRevisionDisplay,
  type RevisionDisplayLevel,
} from '../settings/revision-display.ts';
import type { ServiceContext } from './context.ts';
import { getBlogAccess, loadBlog } from './permissions.ts';

export interface EffectiveRevisionDisplay extends ResolvedRevisionDisplay {
  cap: RevisionDisplayLevel;
  showEditor: boolean;
  showAiInvolvement: boolean;
}

export type RevisionEditor =
  | {
      kind: 'human';
      name: string;
      handle: string | null;
      /** `@user@host` of a remote member. */ remote?: string;
    }
  | { kind: 'agent'; clientId: string | null };

export interface PublishedVersion {
  version: number;
  revisionId: Id;
  publishedAt: Date;
  title: string;
  changeNote: string | null;
  changeKind: RevisionRecord['changeKind'];
  /** Omitted when hidden by the display settings. */
  editor?: RevisionEditor;
  aiInvolved?: boolean;
}

export interface RevisionHistory {
  display: EffectiveRevisionDisplay;
  updatedAt: Date | null;
  versions: PublishedVersion[];
}

export type DiffMode = 'line' | 'char';

export interface RevisionDiff {
  from: { version: number; revisionId: Id; title: string };
  to: { version: number; revisionId: Id; title: string };
  title: Change[];
  body: Change[];
  mode: DiffMode;
}

const CHAR_DIFF_TIMEOUT_MS = 500;

export async function effectiveRevisionDisplay(
  repo: Repository,
  blog: BlogRecord,
  post: PostRecord,
): Promise<EffectiveRevisionDisplay> {
  const settings = await repo.getInstanceSettings();
  const resolved = resolveRevisionDisplay(
    { default: settings.revisionDisplayDefault, cap: settings.revisionDisplayCap },
    blog.revisionDisplayLevel,
    post.revisionDisplayLevel,
  );
  return {
    ...resolved,
    cap: settings.revisionDisplayCap,
    showEditor: blog.revisionShowEditor ?? settings.revisionShowEditor,
    showAiInvolvement: blog.revisionShowAiInvolvement ?? settings.revisionShowAiInvolvement,
  };
}

/** Public revision history and diffs; only published versions are exposed (design §4.2). */
export class RevisionService {
  readonly #ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.#ctx = ctx;
  }

  /**
   * Blog members bypass the display level (preview); everyone else is limited by the
   * resolved level, which is already clamped to the instance cap.
   */
  async history(principal: Principal | null, postId: Id): Promise<RevisionHistory> {
    const { display, revisions } = await this.#load(principal, postId, 'history');
    const versions = await this.#publishedVersions(revisions, display);
    return {
      display,
      updatedAt: versions.at(-1)?.publishedAt ?? null,
      versions,
    };
  }

  async diff(
    principal: Principal | null,
    postId: Id,
    input: { from: number; to: number; mode?: DiffMode },
  ): Promise<RevisionDiff> {
    const { revisions } = await this.#load(principal, postId, 'diff');
    const published = publishedRevisions(revisions);
    const from = published[input.from - 1];
    const to = published[input.to - 1];
    if (!from || !to) throw notFound('version');
    const mode = input.mode ?? 'line';
    return {
      from: { version: input.from, revisionId: from.id, title: from.title },
      to: { version: input.to, revisionId: to.id, title: to.title },
      title: diffChars(from.title, to.title),
      body: diffBody(from.bodyMd, to.bodyMd, mode),
      mode,
    };
  }

  /** All revisions including drafts, for blog members (management UI). */
  async listAll(principal: Principal, postId: Id): Promise<RevisionRecord[]> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    const access = await getBlogAccess(repo, blog, principal.userId);
    if (!access.capabilities.has('read_drafts')) throw notFound('post');
    return repo.listRevisions(post.id);
  }

  async #load(
    principal: Principal | null,
    postId: Id,
    required: RevisionDisplayLevel,
  ): Promise<{ display: EffectiveRevisionDisplay; revisions: RevisionRecord[] }> {
    const { repo } = this.#ctx;
    const post = await repo.getPost(postId);
    if (!post || post.deletedAt || !post.publishedRevisionId) throw notFound('post');
    const blog = await loadBlog(repo, post.blogId);
    const display = await effectiveRevisionDisplay(repo, blog, post);
    if (compareRevisionDisplayLevels(display.level, required) < 0) {
      const access = await getBlogAccess(repo, blog, principal?.userId ?? null);
      if (!access.capabilities.has('read_drafts')) {
        throw new DomainError('forbidden', `revision ${required} is disabled for this post`, {
          reason: 'revision_display_disabled',
          level: display.level,
          clampedByCap: display.clampedByCap,
        });
      }
    }
    return { display, revisions: await repo.listRevisions(post.id) };
  }

  async #publishedVersions(
    revisions: RevisionRecord[],
    display: EffectiveRevisionDisplay,
  ): Promise<PublishedVersion[]> {
    const published = publishedRevisions(revisions);
    const editors = display.showEditor ? await this.#editors(published) : null;
    return published.map((rev, index) => {
      const version: PublishedVersion = {
        version: index + 1,
        revisionId: rev.id,
        publishedAt: rev.publishedAt as Date,
        title: rev.title,
        changeNote: rev.changeNote,
        changeKind: rev.changeKind,
      };
      if (editors) {
        version.editor =
          rev.authorKind === 'agent'
            ? { kind: 'agent', clientId: rev.agentClientId }
            : (editors.get(rev.authorUserId ?? rev.authorActorUri ?? '') ?? {
                kind: 'human',
                name: 'unknown',
                handle: null,
              });
      }
      if (display.showAiInvolvement) {
        const previousNumber = published[index - 1]?.number ?? 0;
        version.aiInvolved = revisions.some(
          (r) =>
            r.number > previousNumber &&
            r.number <= rev.number &&
            (r.authorKind === 'agent' || r.agentClientId !== null),
        );
      }
      return version;
    });
  }

  async #editors(revisions: RevisionRecord[]): Promise<Map<Id, RevisionEditor>> {
    const { repo } = this.#ctx;
    const userIds = [
      ...new Set(revisions.flatMap((r) => (r.authorUserId ? [r.authorUserId] : []))),
    ];
    // Remote members (delegated edits) are shown by their fediverse address.
    const remoteUris = [
      ...new Set(revisions.flatMap((r) => (r.authorActorUri ? [r.authorActorUri] : []))),
    ];
    const remotes = await Promise.all(
      remoteUris.map(async (uri): Promise<[Id, RevisionEditor]> => {
        const remote = await repo.findRemoteActorByUri(uri);
        const address = remote?.handle ? `@${remote.handle}@${remote.host}` : uri;
        return [
          uri,
          { kind: 'human', name: remote?.displayName ?? address, handle: null, remote: address },
        ];
      }),
    );
    const entries = await Promise.all(
      userIds.map(async (userId): Promise<[Id, RevisionEditor]> => {
        const actor = await repo.findActorByUserId(userId);
        if (actor)
          return [userId, { kind: 'human', name: actor.displayName, handle: actor.handle }];
        const user = await repo.getUser(userId);
        return [userId, { kind: 'human', name: user?.name ?? 'unknown', handle: null }];
      }),
    );
    return new Map([...entries, ...remotes]);
  }
}

/** Published versions in publish order (version n = index n-1). */
export function publishedRevisions(revisions: RevisionRecord[]): RevisionRecord[] {
  return revisions
    .filter((r) => r.publishedAt !== null)
    .toSorted(
      (a, b) =>
        (a.publishedAt as Date).getTime() - (b.publishedAt as Date).getTime() ||
        a.number - b.number,
    );
}

function diffBody(before: string, after: string, mode: DiffMode): Change[] {
  if (mode === 'char') {
    const changes = diffChars(before, after, { timeout: CHAR_DIFF_TIMEOUT_MS });
    if (changes) return changes;
  }
  return diffLines(before, after);
}
