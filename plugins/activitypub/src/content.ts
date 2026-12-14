import type { Context } from '@fedify/fedify';
import { Article, Note, type Object as ApObject } from '@fedify/vocab';
import { sanitizeHtml } from '@m-ai-blog/markdown';
import { isBlocked } from './remote.ts';
import type { ApData } from './types.ts';

const MAX_CONTENT_CHARS = 200_000;

const stripTags = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * An object may be stored on behalf of `actor` only when that actor is its sole author
 * and the object lives on the actor's own server. Neither check alone is enough: servers
 * host many accounts, and attributedTo is just a claim inside the payload.
 */
export function isOwnObject(object: ApObject, actor: URL): boolean {
  if (!object.id || object.id.origin !== actor.origin) return false;
  const authors = object.attributionIds;
  return authors.length > 0 && authors.every((author) => author.href === actor.href);
}

/**
 * The object of an Announce, fetched from where it lives: what the announcing actor
 * embedded is not trusted. It must have exactly one author, on the same server as the
 * object, and neither the object nor its author may be blocked (a boost is not a way
 * around the block list).
 */
export async function fetchAnnounced(
  c: Context<ApData>,
  objectId: URL,
): Promise<{ object: Article | Note; author: URL } | null> {
  if (await isBlocked(c.data, objectId)) return null;
  let object: ApObject | null;
  try {
    object = await c.lookupObject(objectId);
  } catch {
    return null;
  }
  if (!(object instanceof Article || object instanceof Note)) return null;
  if (object.id?.href !== objectId.href) return null;
  const [author, ...others] = object.attributionIds;
  if (!author || others.length > 0 || author.origin !== objectId.origin) return null;
  if (await isBlocked(c.data, author)) return null;
  return { object, author };
}

export function contentOf(object: ApObject, objectId: URL) {
  const html = (object.content?.toString() ?? '').slice(0, MAX_CONTENT_CHARS);
  const summary = object.summary ? stripTags(object.summary.toString()).slice(0, 500) : null;
  const link = object.url instanceof URL ? object.url : (object.url?.href ?? null);
  return {
    url: link && /^https?:$/.test(link.protocol) ? link.href : objectId.href,
    title: object.name ? stripTags(object.name.toString()).slice(0, 300) : null,
    summary: summary || null,
    // Remote HTML is never trusted: sanitize before it is stored.
    contentHtml: html ? sanitizeHtml(html).html : null,
    publishedAt: object.published ? new Date(object.published.epochMilliseconds) : null,
  };
}
