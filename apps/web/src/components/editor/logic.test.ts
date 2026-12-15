import { describe, expect, it } from 'vite-plus/test';
import { singleSuggestion } from './remote-edit.ts';
import { initialSaveState, saveLabel, saveReducer, shouldAutosave } from './autosave.ts';
import { buildDiffRows, collapseRows, diffStats, diffTitle } from './diff-lines.ts';
import { effectiveNote, inheritedLevel, levelOptions, parseLevelValue } from './display-options.ts';
import { authorLabel, formatRemaining, groupByStatus } from './format.ts';
import { buildFrontmatter, parseTopics, readFrontmatter, slugError } from './frontmatter.ts';

describe('autosave reducer', () => {
  const at = new Date('2026-12-15T00:00:00Z');

  it('keeps edits made during a save dirty', () => {
    let s = saveReducer(initialSaveState(), { type: 'edit' });
    expect(shouldAutosave(s)).toBe(true);
    s = saveReducer(s, { type: 'save_start' });
    expect(shouldAutosave(s)).toBe(false);
    s = saveReducer(s, { type: 'edit' });
    expect(s.status).toBe('saving');
    s = saveReducer(s, { type: 'save_success', at });
    expect(s.status).toBe('dirty');
    expect(shouldAutosave(s)).toBe(true);
    s = saveReducer(saveReducer(s, { type: 'save_start' }), { type: 'save_success', at });
    expect(s.status).toBe('saved');
    expect(saveLabel(s, () => '09:00')).toBe('保存済み (09:00)');
  });

  it('stops autosaving on conflict until reset', () => {
    let s = saveReducer(saveReducer(initialSaveState(), { type: 'edit' }), { type: 'save_start' });
    s = saveReducer(s, { type: 'conflict' });
    s = saveReducer(s, { type: 'edit' });
    expect(s.status).toBe('conflict');
    expect(shouldAutosave(s)).toBe(false);
    s = saveReducer(s, { type: 'reset', at });
    expect(s.status).toBe('saved');
    expect(shouldAutosave(s)).toBe(false);
  });

  it('retries after an error', () => {
    let s = saveReducer(saveReducer(initialSaveState(), { type: 'edit' }), { type: 'save_start' });
    s = saveReducer(s, { type: 'save_error', message: 'offline' });
    expect(shouldAutosave(s)).toBe(true);
    expect(saveLabel(s, String)).toContain('offline');
  });
});

describe('diff rows', () => {
  it('numbers unchanged, removed and added lines', () => {
    const rows = buildDiffRows('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(rows.map((r) => [r.kind, r.oldNumber, r.newNumber, r.text])).toEqual([
      ['same', 1, 1, 'a'],
      ['removed', 2, null, 'b'],
      ['added', null, 2, 'B'],
      ['same', 3, 3, 'c'],
      ['added', null, 4, 'd'],
    ]);
    expect(diffStats(rows)).toEqual({ added: 2, removed: 1 });
  });

  it('pairs changed lines with word highlights in word mode', () => {
    const rows = buildDiffRows('hello old world\n', 'hello new world\n', 'word');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('changed');
    expect(rows[0]?.oldSegments?.find((s) => s.kind === 'removed')?.text).toBe('old');
    expect(rows[0]?.newSegments?.find((s) => s.kind === 'added')?.text).toBe('new');
  });

  it('collapses long unchanged runs', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const after = before.replace('l10', 'X');
    const collapsed = collapseRows(buildDiffRows(before, after), 2);
    expect(collapsed[0]).toEqual({ kind: 'skip', count: 8 });
    expect(collapsed.at(-1)).toEqual({ kind: 'skip', count: 7 });
  });

  it('diffs titles by character', () => {
    expect(diffTitle('abc', 'abd').filter((s) => s.kind !== 'same')).toEqual([
      { text: 'c', kind: 'removed' },
      { text: 'd', kind: 'added' },
    ]);
  });
});

describe('revision display options', () => {
  it('disables levels above the cap and labels inheritance', () => {
    const options = levelOptions({ allowedLevels: ['off', 'updated'], inherited: 'updated' });
    expect(options[0]).toEqual({
      value: '',
      label: '上位に従う (現在: 最終更新日のみ)',
      disabled: false,
    });
    expect(options.filter((o) => o.disabled).map((o) => o.value)).toEqual(['history', 'diff']);
  });

  it('resolves the inherited level through the blog and clamps it', () => {
    expect(inheritedLevel({ default: 'diff', cap: 'history' }, null)).toBe('history');
    expect(inheritedLevel({ default: 'off', cap: 'diff' }, 'updated')).toBe('updated');
    expect(effectiveNote({ level: 'history', clampedByCap: true })).toContain('上限により');
    expect(parseLevelValue('')).toBeNull();
    expect(parseLevelValue('diff')).toBe('diff');
  });
});

describe('frontmatter fields', () => {
  it('normalizes topics', () => {
    expect(parseTopics('React, #TypeScript  react、cloudflare a b c')).toEqual([
      'react',
      'typescript',
      'cloudflare',
      'a',
      'b',
    ]);
  });

  it('round-trips while keeping unknown keys', () => {
    const read = readFrontmatter(
      JSON.stringify({ emoji: '🐙', topics: ['x', 1], published: true }),
    );
    expect(read).toEqual({ emoji: '🐙', topics: ['x'], toc: true, rest: { published: true } });
    expect(buildFrontmatter({ emoji: ' ', topics: [], toc: true }, read.rest)).toEqual({
      published: true,
    });
    expect(readFrontmatter(null)).toEqual({ emoji: '', topics: [], toc: true, rest: {} });
  });

  it('stores the toc switch only when it is off', () => {
    const off = readFrontmatter({ emoji: '📝', toc: false, zenn: { slug: 'a' } });
    expect(off.toc).toBe(false);
    expect(off.rest).toEqual({ zenn: { slug: 'a' } });
    expect(buildFrontmatter({ ...off, toc: false }, off.rest)).toEqual({
      zenn: { slug: 'a' },
      emoji: '📝',
      toc: false,
    });
    // Turning it back on removes the key instead of writing `toc: true`.
    expect(buildFrontmatter({ ...off, toc: true }, off.rest)).toEqual({
      zenn: { slug: 'a' },
      emoji: '📝',
    });
    // Only `false` hides it, like the public page; other values read as on.
    expect(readFrontmatter({ toc: 'no' }).toc).toBe(true);
    expect(readFrontmatter({ toc: true }).toc).toBe(true);
  });

  it('validates slugs like the server', () => {
    expect(slugError('my-post_1')).toBeNull();
    expect(slugError('-bad')).not.toBeNull();
    expect(slugError('Upper')).not.toBeNull();
    expect(slugError('revisions')).not.toBeNull();
    expect(slugError('remote')).not.toBeNull();
  });
});

describe('format helpers', () => {
  const now = new Date('2026-12-15T00:00:00Z');

  it('formats the remaining time until publish', () => {
    expect(formatRemaining('2026-12-15T00:03:05Z', now)).toBe('あと 3 分 05 秒');
    expect(formatRemaining('2026-12-15T02:30:00Z', now)).toBe('あと 2 時間 30 分');
    expect(formatRemaining('2026-12-17T01:00:00Z', now)).toBe('あと 2 日 1 時間');
    expect(formatRemaining('2026-12-14T23:59:00Z', now)).toBeNull();
  });

  it('groups posts by status', () => {
    const rows = [
      { post: { status: 'published' as const }, id: 1 },
      { post: { status: 'draft' as const }, id: 2 },
      { post: { status: 'draft' as const }, id: 3 },
    ];
    const groups = groupByStatus(rows);
    expect(groups.draft.map((r) => r.id)).toEqual([2, 3]);
    expect(groups.scheduled).toEqual([]);
  });

  it('keeps a live post under published while it is reworked', () => {
    const rows = [
      { post: { status: 'published' as const, publishedRevisionId: 'r1' }, id: 1 },
      { post: { status: 'draft' as const, publishedRevisionId: 'r2' }, id: 2 },
      { post: { status: 'draft' as const, publishedRevisionId: null }, id: 3 },
    ];
    const groups = groupByStatus(rows);
    expect(groups.draft.map((r) => r.id)).toEqual([2, 3]);
    expect(groups.published.map((r) => r.id)).toEqual([1, 2]);
  });

  it('labels the author kind', () => {
    expect(authorLabel({ authorKind: 'agent', agentClientId: 'claude' })).toBe('AI (claude)');
    expect(authorLabel({ authorKind: 'human', agentClientId: null })).toBe('人間');
  });
});

describe('singleSuggestion', () => {
  const apply = (before: string, after: string) => {
    const s = singleSuggestion(before, after);
    return s ? before.slice(0, s.rangeStart) + s.replacement + before.slice(s.rangeEnd) : before;
  };

  it('is null without a change', () => {
    expect(singleSuggestion('same', 'same')).toBeNull();
  });

  it('covers only what changed', () => {
    expect(singleSuggestion('one two three', 'one 2 three')).toEqual({
      rangeStart: 4,
      rangeEnd: 7,
      replacement: '2',
    });
  });

  it('round-trips insertions, deletions and repeated text', () => {
    for (const [before, after] of [
      ['abc', 'abXc'],
      ['abXc', 'abc'],
      ['aaa', 'aaaa'],
      ['aaaa', 'aa'],
      ['', 'new'],
      ['old', ''],
      ['abab', 'ab'],
    ] as const) {
      expect(apply(before, after)).toBe(after);
    }
  });
});
