import { diffChars, diffLines, diffWordsWithSpace, type Change } from 'diff';

export type DiffMode = 'line' | 'word';

export interface DiffSegment {
  text: string;
  kind: 'same' | 'added' | 'removed';
}

export interface DiffRow {
  kind: 'same' | 'added' | 'removed' | 'changed';
  oldNumber: number | null;
  newNumber: number | null;
  /** For 'changed' rows: inline segments of the old / new line. */
  oldSegments?: DiffSegment[];
  newSegments?: DiffSegment[];
  text: string;
}

export interface DiffStats {
  added: number;
  removed: number;
}

const splitLines = (value: string): string[] => {
  const lines = value.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

const segmentsOf = (changes: Change[], side: 'old' | 'new'): DiffSegment[] =>
  changes.flatMap((c): DiffSegment[] => {
    if (c.added) return side === 'new' ? [{ text: c.value, kind: 'added' }] : [];
    if (c.removed) return side === 'old' ? [{ text: c.value, kind: 'removed' }] : [];
    return [{ text: c.value, kind: 'same' }];
  });

/**
 * Unified line diff (jsdiff). Adjacent removed/added runs of equal length are paired
 * into 'changed' rows with word-level highlights when mode is 'word'.
 */
export function buildDiffRows(before: string, after: string, mode: DiffMode = 'line'): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 1;
  let newNo = 1;
  const changes = diffLines(before, after);
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    const next = changes[i + 1];
    if (change.removed && next?.added && mode === 'word') {
      const removed = splitLines(change.value);
      const added = splitLines(next.value);
      const paired = Math.min(removed.length, added.length);
      for (let k = 0; k < paired; k++) {
        const inline = diffWordsWithSpace(removed[k]!, added[k]!);
        rows.push({
          kind: 'changed',
          oldNumber: oldNo++,
          newNumber: newNo++,
          oldSegments: segmentsOf(inline, 'old'),
          newSegments: segmentsOf(inline, 'new'),
          text: added[k]!,
        });
      }
      for (const line of removed.slice(paired)) {
        rows.push({ kind: 'removed', oldNumber: oldNo++, newNumber: null, text: line });
      }
      for (const line of added.slice(paired)) {
        rows.push({ kind: 'added', oldNumber: null, newNumber: newNo++, text: line });
      }
      i++;
      continue;
    }
    for (const line of splitLines(change.value)) {
      if (change.added)
        rows.push({ kind: 'added', oldNumber: null, newNumber: newNo++, text: line });
      else if (change.removed)
        rows.push({ kind: 'removed', oldNumber: oldNo++, newNumber: null, text: line });
      else rows.push({ kind: 'same', oldNumber: oldNo++, newNumber: newNo++, text: line });
    }
  }
  return rows;
}

export function diffStats(rows: readonly DiffRow[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === 'added') added++;
    else if (row.kind === 'removed') removed++;
    else if (row.kind === 'changed') {
      added++;
      removed++;
    }
  }
  return { added, removed };
}

/** Collapses long unchanged runs, keeping `context` lines around each change. */
export function collapseRows(
  rows: readonly DiffRow[],
  context = 3,
): Array<DiffRow | { kind: 'skip'; count: number }> {
  const keep = rows.map(() => false);
  rows.forEach((row, index) => {
    if (row.kind === 'same') return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(rows.length - 1, index + context);
      k++
    ) {
      keep[k] = true;
    }
  });
  const result: Array<DiffRow | { kind: 'skip'; count: number }> = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (keep[index]) {
      if (skipped) result.push({ kind: 'skip', count: skipped });
      skipped = 0;
      result.push(row);
    } else skipped++;
  });
  if (skipped) result.push({ kind: 'skip', count: skipped });
  return result;
}

/** Character diff for short single-line fields such as the title. */
export const diffTitle = (before: string, after: string): DiffSegment[] =>
  diffChars(before, after).map((c) => ({
    text: c.value,
    kind: c.added ? 'added' : c.removed ? 'removed' : 'same',
  }));
