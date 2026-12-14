// Server-only helpers for public pages (RSC). Do not import from client components.
import { env } from 'cloudflare:workers';
import { isDomainError, sessionPrincipal, type Principal, type Services } from '@m-ai-blog/core';
import { buildServices, getAuth, type ServerEnv } from '@m-ai-blog/server';
import { getRequest } from 'waku/router/server';

const cache = new WeakMap<object, Services>();

export const serverEnv = (): ServerEnv => env as unknown as ServerEnv;

export function getServices(): Services {
  const e = serverEnv();
  let services = cache.get(e);
  if (!services) {
    services = buildServices(e);
    cache.set(e, services);
  }
  return services;
}

export interface Viewer {
  userId: string;
  name: string;
  isAdmin: boolean;
  principal: Principal;
}

/** The signed-in user of the current request, or null. */
export async function getViewer(): Promise<Viewer | null> {
  const headers = getRequest().headers;
  if (!/better-auth\.session_token=/.test(headers.get('cookie') ?? '')) return null;
  const session = await getAuth(serverEnv()).api.getSession({ headers });
  if (!session) return null;
  const user = await getServices().context.repo.getUser(session.user.id);
  // Pending (awaiting approval) and suspended accounts browse like signed-out visitors.
  if (!user || user.status !== 'active') return null;
  return {
    userId: session.user.id,
    name: session.user.name,
    isAdmin: user?.role === 'admin',
    principal: sessionPrincipal(session.user.id),
  };
}

export const requestUrl = (): URL => new URL(getRequest().url);

export function readCookie(name: string): string | null {
  const header = getRequest().headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/** Runs a lookup and maps DomainError(not_found / forbidden) to null. */
export async function orNull<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    if (isDomainError(error) && (error.code === 'not_found' || error.code === 'forbidden')) {
      return null;
    }
    throw error;
  }
}
