import { DomainError, type DomainErrorCode } from '@m-ai-blog/core';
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
};

export function errorResponse(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof DomainError) {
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
