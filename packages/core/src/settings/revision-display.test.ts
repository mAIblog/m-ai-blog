import { describe, expect, it } from 'vite-plus/test';
import {
  allowedLevels,
  compareRevisionDisplayLevels,
  isRevisionDisplayLevel,
  resolveRevisionDisplay,
} from './revision-display.ts';

describe('resolveRevisionDisplay', () => {
  const instance = { default: 'updated', cap: 'history' } as const;

  it('falls back to the instance default when blog and post are null', () => {
    expect(resolveRevisionDisplay(instance, null, null)).toEqual({
      level: 'updated',
      clampedByCap: false,
      source: 'instance',
    });
  });

  it('uses the blog value when the post inherits', () => {
    expect(resolveRevisionDisplay(instance, 'off', null)).toEqual({
      level: 'off',
      clampedByCap: false,
      source: 'blog',
    });
  });

  it('prefers the post value over the blog value', () => {
    expect(resolveRevisionDisplay(instance, 'off', 'history')).toEqual({
      level: 'history',
      clampedByCap: false,
      source: 'post',
    });
  });

  it('clamps a post value above the cap', () => {
    expect(resolveRevisionDisplay(instance, null, 'diff')).toEqual({
      level: 'history',
      clampedByCap: true,
      source: 'post',
    });
  });

  it('clamps a blog value above the cap', () => {
    expect(resolveRevisionDisplay({ default: 'off', cap: 'updated' }, 'diff', null)).toEqual({
      level: 'updated',
      clampedByCap: true,
      source: 'blog',
    });
  });

  it('clamps an instance default above the cap', () => {
    expect(resolveRevisionDisplay({ default: 'diff', cap: 'off' }, null, null)).toEqual({
      level: 'off',
      clampedByCap: true,
      source: 'instance',
    });
  });

  it('does not report clamping when the value equals the cap', () => {
    expect(resolveRevisionDisplay(instance, null, 'history').clampedByCap).toBe(false);
  });

  it('lets a post lower the level below the blog value', () => {
    expect(resolveRevisionDisplay({ default: 'diff', cap: 'diff' }, 'diff', 'off')).toEqual({
      level: 'off',
      clampedByCap: false,
      source: 'post',
    });
  });
});

describe('allowedLevels', () => {
  it('returns levels up to and including the cap in order', () => {
    expect(allowedLevels('off')).toEqual(['off']);
    expect(allowedLevels('updated')).toEqual(['off', 'updated']);
    expect(allowedLevels('history')).toEqual(['off', 'updated', 'history']);
    expect(allowedLevels('diff')).toEqual(['off', 'updated', 'history', 'diff']);
  });
});

describe('helpers', () => {
  it('validates level strings', () => {
    expect(isRevisionDisplayLevel('diff')).toBe(true);
    expect(isRevisionDisplayLevel('full')).toBe(false);
    expect(isRevisionDisplayLevel(null)).toBe(false);
  });

  it('orders levels', () => {
    expect(compareRevisionDisplayLevels('off', 'diff')).toBeLessThan(0);
    expect(compareRevisionDisplayLevels('history', 'updated')).toBeGreaterThan(0);
    expect(compareRevisionDisplayLevels('updated', 'updated')).toBe(0);
  });
});
