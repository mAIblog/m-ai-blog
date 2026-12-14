import type { CSSProperties } from 'react';
import type { BlogAppearance } from '@m-ai-blog/core';

/** Accent override as an inline custom property (the value is validated server-side). */
export const accentStyle = (appearance: BlogAppearance | null): CSSProperties | undefined =>
  appearance?.accentColor
    ? ({ '--mb-color-accent': appearance.accentColor } as CSSProperties)
    : undefined;

const PAGE_SIZE = 20;

export function pageFromUrl(url: URL): { page: number; limit: number; offset: number } {
  const raw = Number(url.searchParams.get('page') ?? '1');
  const page = Number.isInteger(raw) && raw >= 1 && raw <= 1000 ? raw : 1;
  return { page, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
}

export const PAGE_SIZE_DEFAULT = PAGE_SIZE;
