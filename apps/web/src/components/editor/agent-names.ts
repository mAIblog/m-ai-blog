'use client';

import { useEffect, useState } from 'react';
import { api } from './api.ts';

export const AGENT_FALLBACK_NAME = 'AI エージェント';

type FetchNames = (ids: string[]) => Promise<Record<string, string>>;

/** Batches lookups made in the same tick into one request and caches the answers. */
export function createAgentNameResolver(fetchNames: FetchNames) {
  const cache = new Map<string, Promise<string>>();
  let queue = new Map<string, (name: string) => void>();
  let scheduled = false;

  const flush = () => {
    const batch = queue;
    queue = new Map();
    scheduled = false;
    fetchNames([...batch.keys()]).then(
      (names) => {
        for (const [id, resolve] of batch) resolve(names[id] || AGENT_FALLBACK_NAME);
      },
      () => {
        for (const [id, resolve] of batch) {
          cache.delete(id);
          resolve(AGENT_FALLBACK_NAME);
        }
      },
    );
  };

  return (clientId: string): Promise<string> => {
    let name = cache.get(clientId);
    if (!name) {
      name = new Promise<string>((resolve) => queue.set(clientId, resolve));
      cache.set(clientId, name);
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 0);
      }
    }
    return name;
  };
}

const resolveAgentName = createAgentNameResolver(async (ids) => {
  const query = ids.map((id) => `id=${encodeURIComponent(id)}`).join('&');
  const { clients } = await api<{ clients: Record<string, string> }>(
    `/api/agents/clients?${query}`,
  );
  return clients;
});

/** OAuth client_name for an agent client ID; null while loading. */
export function useAgentName(clientId: string | null | undefined): string | null {
  const [name, setName] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!clientId) return;
    let active = true;
    void resolveAgentName(clientId).then((resolved) => {
      if (active) setName({ id: clientId, name: resolved });
    });
    return () => {
      active = false;
    };
  }, [clientId]);
  return clientId && name?.id === clientId ? name.name : null;
}
