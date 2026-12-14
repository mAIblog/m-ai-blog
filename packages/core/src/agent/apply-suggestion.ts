import { DomainError } from '../errors.ts';

export interface SuggestionPatch {
  rangeStart: number;
  rangeEnd: number;
  replacement: string;
  originalText: string | null;
}

/**
 * Applies a suggestion made against `baseBody` to `headBody`. When the head moved on, the
 * original text is looked up at the same offsets first, then as a unique occurrence.
 */
export function applySuggestion(
  headBody: string,
  patch: SuggestionPatch,
  options: { sameRevision: boolean },
): string {
  const splice = (start: number, end: number) =>
    headBody.slice(0, start) + patch.replacement + headBody.slice(end);
  if (options.sameRevision) {
    if (patch.rangeEnd > headBody.length) throw stale();
    return splice(patch.rangeStart, patch.rangeEnd);
  }
  const original = patch.originalText;
  if (original === null) throw stale();
  if (headBody.slice(patch.rangeStart, patch.rangeEnd) === original) {
    return splice(patch.rangeStart, patch.rangeEnd);
  }
  if (original.length === 0) throw stale();
  const first = headBody.indexOf(original);
  if (first < 0 || headBody.indexOf(original, first + 1) >= 0) throw stale();
  return splice(first, first + original.length);
}

/** Finds the range of `text`; it must occur exactly once (or pick `occurrence`, 1-based). */
export function locateText(
  body: string,
  text: string,
  occurrence?: number,
): { rangeStart: number; rangeEnd: number } {
  if (text.length === 0) throw new DomainError('validation', 'original_text must not be empty');
  const hits: number[] = [];
  for (let i = body.indexOf(text); i >= 0; i = body.indexOf(text, i + 1)) hits.push(i);
  if (hits.length === 0) {
    throw new DomainError('validation', 'original_text was not found in the revision');
  }
  const index = occurrence === undefined ? (hits.length === 1 ? 0 : -1) : occurrence - 1;
  const start = hits[index];
  if (start === undefined) {
    throw new DomainError(
      'validation',
      `original_text occurs ${hits.length} times; pass occurrence`,
    );
  }
  return { rangeStart: start, rangeEnd: start + text.length };
}

function stale(): DomainError {
  return new DomainError('conflict', 'the suggestion no longer applies to the current text', {
    reason: 'suggestion_stale',
  });
}
