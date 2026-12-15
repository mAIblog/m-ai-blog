import {
  DomainError,
  rateLimitMessage,
  type DomainErrorCode,
  type RateLimitDetails,
} from '@m-ai-blog/core';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { AppEnv } from './types.ts';

const STATUS: Record<DomainErrorCode, ContentfulStatusCode> = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  invalid_state: 409,
  validation: 400,
  gone: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
};

const retryAfterOf = (details: Record<string, unknown> | undefined): number | null => {
  const value = details?.retry_after;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
};

/** 429 with Retry-After (when retrying can help) and the same body MCP tools return. */
export function rateLimitResponse(details: RateLimitDetails): Response {
  const retryAfter = retryAfterOf({ ...details });
  return Response.json(
    {
      error: 'rate_limited',
      message: rateLimitMessage(details),
      retry_after: details.retry_after,
      details,
    },
    { status: 429, headers: retryAfter ? { 'Retry-After': String(retryAfter) } : {} },
  );
}

export function errorResponse(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof DomainError) {
    const retryAfter = error.code === 'rate_limited' ? retryAfterOf(error.details) : null;
    if (retryAfter) c.header('Retry-After', String(retryAfter));
    return c.json(
      {
        error: error.code,
        message: error.message,
        ...(error.details && { details: error.details }),
      },
      STATUS[error.code],
    );
  }
  if (error instanceof HTTPException) return error.getResponse();
  console.error(error);
  return c.json({ error: 'internal_error' }, 500);
}

const validationFailed = (issues: z.core.$ZodIssue[]): HTTPException =>
  new HTTPException(400, {
    res: Response.json(
      {
        error: 'validation',
        issues: issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      { status: 400 },
    ),
  });

export async function parseJson<T extends z.ZodType>(
  c: Context<AppEnv>,
  schema: T,
): Promise<z.output<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HTTPException(400, {
      res: Response.json({ error: 'validation', message: 'invalid JSON body' }, { status: 400 }),
    });
  }
  const result = schema.safeParse(body);
  if (!result.success) throw validationFailed(result.error.issues);
  return result.data;
}

export function parseQuery<T extends z.ZodType>(c: Context<AppEnv>, schema: T): z.output<T> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) throw validationFailed(result.error.issues);
  return result.data;
}
