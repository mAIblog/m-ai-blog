export const REVISION_DISPLAY_LEVELS = ['off', 'updated', 'history', 'diff'] as const;

export type RevisionDisplayLevel = (typeof REVISION_DISPLAY_LEVELS)[number];

export type RevisionDisplaySource = 'instance' | 'blog' | 'post';

export interface InstanceRevisionDisplay {
  default: RevisionDisplayLevel;
  cap: RevisionDisplayLevel;
}

export interface ResolvedRevisionDisplay {
  level: RevisionDisplayLevel;
  clampedByCap: boolean;
  source: RevisionDisplaySource;
}

const rank = (level: RevisionDisplayLevel): number => REVISION_DISPLAY_LEVELS.indexOf(level);

export const isRevisionDisplayLevel = (value: unknown): value is RevisionDisplayLevel =>
  typeof value === 'string' && (REVISION_DISPLAY_LEVELS as readonly string[]).includes(value);

export const compareRevisionDisplayLevels = (
  a: RevisionDisplayLevel,
  b: RevisionDisplayLevel,
): number => rank(a) - rank(b);

/** Inheritance: post -> blog -> instance default; the result is clamped to the instance cap. */
export function resolveRevisionDisplay(
  instance: InstanceRevisionDisplay,
  blog: RevisionDisplayLevel | null,
  post: RevisionDisplayLevel | null,
): ResolvedRevisionDisplay {
  let inherited: RevisionDisplayLevel;
  let source: RevisionDisplaySource;
  if (post !== null) {
    inherited = post;
    source = 'post';
  } else if (blog !== null) {
    inherited = blog;
    source = 'blog';
  } else {
    inherited = instance.default;
    source = 'instance';
  }

  if (rank(inherited) > rank(instance.cap)) {
    return { level: instance.cap, clampedByCap: true, source };
  }
  return { level: inherited, clampedByCap: false, source };
}

/** Levels selectable in settings UI under the given cap (inclusive). */
export function allowedLevels(cap: RevisionDisplayLevel): RevisionDisplayLevel[] {
  return REVISION_DISPLAY_LEVELS.filter((level) => rank(level) <= rank(cap));
}
