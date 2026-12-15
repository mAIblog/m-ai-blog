import type { FollowRecord, RemoteActorRecord } from './follow/repository.ts';
import type { ActorRecord, BlogRecord, PostRecord, RevisionRecord } from './repository.ts';

export type FollowTarget =
  | { kind: 'local'; blog: BlogRecord }
  | { kind: 'remote'; actor: RemoteActorRecord };

export interface HookPayloads {
  'post:afterPublish': { post: PostRecord; revision: RevisionRecord };
  /** The site switched to a new published revision (delivered or not). */
  'post:afterUpdate': { post: PostRecord; revision: RevisionRecord; previousRevisionId: string };
  /**
   * The post's delivery to other servers is due (design §4): fired once per publish, after the
   * grace period, with the published revision of that moment. Federation plugins send here.
   */
  'post:federate': { post: PostRecord; revision: RevisionRecord };
  /** `delivered`: the post had reached other servers, so they should be told to drop it. */
  'post:afterDelete': { post: PostRecord; reason: 'deleted' | 'unpublished'; delivered: boolean };
  /**
   * A blog and its actor were deleted with an account (design §3.1). `federatedPostIds`: its
   * posts that had reached other servers; federation plugins retract them and the actor.
   */
  'blog:afterDelete': {
    blog: BlogRecord;
    actor: ActorRecord;
    federatedPostIds: string[];
    reason: 'account_deleted';
  };
  'follow:afterCreate': { follow: FollowRecord; target: FollowTarget };
  'follow:afterDelete': { follow: FollowRecord; target: FollowTarget };
}

export type HookName = keyof HookPayloads;
export type HookHandler<K extends HookName> = (payload: HookPayloads[K]) => void | Promise<void>;

/** Gates run before an operation and may veto it (design §6 `post:beforePublish`). */
export interface GatePayloads {
  'post:beforePublish': { post: PostRecord; revision: RevisionRecord };
}

export type GateName = keyof GatePayloads;
export type GateDecision = void | undefined | { allow: false; reason: string };
export type GateHandler<K extends GateName> = (
  payload: GatePayloads[K],
) => GateDecision | Promise<GateDecision>;
export type GateResult = { allowed: true } | { allowed: false; reason: string };

export interface HookBusOptions {
  onError?: (hook: HookName | GateName, error: unknown) => void;
}

/**
 * Minimal in-process hook bus; the plugin SDK connects plugins to it. After-hooks must not
 * break the operation that fired them, so handler errors are reported via onError and
 * swallowed. Gates fail closed: a throwing gate denies the operation.
 */
export class HookBus {
  readonly #handlers = new Map<HookName, Array<HookHandler<never>>>();
  readonly #gates = new Map<GateName, Array<GateHandler<never>>>();
  readonly #onError: (hook: HookName | GateName, error: unknown) => void;

  constructor(options: HookBusOptions = {}) {
    this.#onError =
      options.onError ?? ((hook, error) => console.error(`hook ${hook} failed`, error));
  }

  on<K extends HookName>(name: K, handler: HookHandler<K>): () => void {
    const list = this.#handlers.get(name) ?? [];
    list.push(handler as HookHandler<never>);
    this.#handlers.set(name, list);
    return () => {
      const current = this.#handlers.get(name);
      if (current) {
        this.#handlers.set(
          name,
          current.filter((h) => h !== handler),
        );
      }
    };
  }

  async emit<K extends HookName>(name: K, payload: HookPayloads[K]): Promise<void> {
    for (const handler of this.#handlers.get(name) ?? []) {
      try {
        await (handler as HookHandler<K>)(payload);
      } catch (error) {
        this.#onError(name, error);
      }
    }
  }

  gate<K extends GateName>(name: K, handler: GateHandler<K>): () => void {
    const list = this.#gates.get(name) ?? [];
    list.push(handler as GateHandler<never>);
    this.#gates.set(name, list);
    return () => {
      const current = this.#gates.get(name);
      if (current) {
        this.#gates.set(
          name,
          current.filter((h) => h !== handler),
        );
      }
    };
  }

  /** Runs the gates in order; the first denial wins. */
  async check<K extends GateName>(name: K, payload: GatePayloads[K]): Promise<GateResult> {
    for (const handler of this.#gates.get(name) ?? []) {
      try {
        const decision = await (handler as GateHandler<K>)(payload);
        if (decision && decision.allow === false) {
          return { allowed: false, reason: decision.reason };
        }
      } catch (error) {
        this.#onError(name, error);
        return { allowed: false, reason: 'gate_error' };
      }
    }
    return { allowed: true };
  }
}
