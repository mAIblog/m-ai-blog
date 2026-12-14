// Vitest (Node) stand-in for the workerd-only `cloudflare:workers` module.
export class WorkerEntrypoint<Env = unknown, Ctx = unknown> {
  protected ctx: Ctx;
  protected env: Env;

  constructor(ctx: Ctx, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

export const env = {};
