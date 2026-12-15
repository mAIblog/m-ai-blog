import { agentClientIdOf, type Principal } from '../principal.ts';
import type { AuditEntry } from '../repository.ts';
import type { ServiceContext } from './context.ts';

export function audit(
  ctx: ServiceContext,
  principal: Principal | null,
  entry: Omit<AuditEntry, 'actorUserId' | 'agentClientId'> & { actorUserId?: string | null },
): Promise<void> {
  const batch = principal?.via === 'agent' ? principal.batch : undefined;
  return ctx.repo.insertAudit({
    ...entry,
    ...(batch && { metadata: { ...entry.metadata, batch } }),
    actorUserId: entry.actorUserId ?? principal?.userId ?? null,
    agentClientId: principal ? agentClientIdOf(principal) : null,
  });
}
