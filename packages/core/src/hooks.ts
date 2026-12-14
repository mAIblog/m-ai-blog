import type { PostRecord, RevisionRecord } from './repository.ts';

export interface HookPayloads {
  'post:afterPublish': { post: PostRecord; revision: RevisionRecord };
  'post:afterUpdate': { post: PostRecord; revision: RevisionRecord; previousRevisionId: string };
  'post:afterDelete': { post: PostRecord; reason: 'deleted' | 'unpublished' };
}

export type HookName = keyof HookPayloads;
export type HookHandler<K extends HookName> = (payload: HookPayloads[K]) => void | Promise<void>;

export interface HookBusOptions {
  onError?: (hook: HookName, error: unknown) => void;
}

/**
 * Minimal in-process hook bus. After-hooks must not break the operation that fired them,
 * so handler errors are reported via onError and swallowed. Will back the plugin SDK later.
 */
export class HookBus {
  readonly #handlers = new Map<HookName, Array<HookHandler<never>>>();
  readonly #onError: (hook: HookName, error: unknown) => void;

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
}
