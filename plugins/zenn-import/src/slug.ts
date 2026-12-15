import { generateSlug, isReservedSlug, isValidSlug } from '@m-ai-blog/core';

export type SlugConflict = 'none' | 'exists' | 'duplicate' | 'reserved' | 'invalid';

export interface SlugPlan {
  /** The Zenn slug adapted to this server's slug rule (null when nothing usable is left). */
  slug: string | null;
  conflict: SlugConflict;
  /** A free alternative to use instead (always set). */
  suggestion: string;
}

/** Zenn slugs are [a-z0-9_-]{12,50}; this server also wants alphanumeric first and last characters. */
export function normalizeSlug(value: string): string | null {
  const slug = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/-{2,}/g, '-')
    .replace(/^[-_]+/, '')
    .replace(/[-_]+$/, '')
    .slice(0, 100)
    .replace(/[-_]+$/, '');
  return slug !== '' && isValidSlug(slug) ? slug : null;
}

/** A free slug derived from base ("base-zenn", "base-zenn-2", ...), or a random one. */
export function freeSlug(base: string | null, taken: ReadonlySet<string>): string {
  if (base) {
    const stem = base.slice(0, 90);
    for (let n = 1; n <= 50; n++) {
      const candidate = n === 1 ? `${stem}-zenn` : `${stem}-zenn-${n}`;
      if (isValidSlug(candidate) && !isReservedSlug(candidate) && !taken.has(candidate)) {
        return candidate;
      }
    }
  }
  for (;;) {
    const candidate = generateSlug();
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Plans the slugs of a batch: the Zenn slug when it is free; otherwise the conflict and a free
 * suggestion. Earlier items win a slug that appears twice in the batch.
 */
export function planSlugs(slugs: string[], existing: ReadonlySet<string>): SlugPlan[] {
  const used = new Set(existing);
  const claimed = new Set<string>();
  const plans: SlugPlan[] = [];
  for (const raw of slugs) {
    const slug = normalizeSlug(raw);
    let conflict: SlugConflict = 'none';
    if (!slug) conflict = 'invalid';
    else if (isReservedSlug(slug)) conflict = 'reserved';
    else if (existing.has(slug)) conflict = 'exists';
    else if (claimed.has(slug)) conflict = 'duplicate';
    if (slug && conflict === 'none') {
      claimed.add(slug);
      used.add(slug);
      plans.push({ slug, conflict, suggestion: slug });
      continue;
    }
    plans.push({ slug, conflict, suggestion: '' });
  }
  // Suggestions are picked after every free Zenn slug is claimed, so they never steal one.
  for (const plan of plans) {
    if (plan.conflict === 'none') continue;
    plan.suggestion = freeSlug(plan.slug, used);
    used.add(plan.suggestion);
  }
  return plans;
}
