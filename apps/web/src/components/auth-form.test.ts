import { describe, expect, it } from 'vite-plus/test';
import { safeNextPath, signupLabels } from './auth-form';

describe('safeNextPath', () => {
  it('keeps same-origin paths', () => {
    expect(safeNextPath('/dashboard/posts/1?x=1')).toBe('/dashboard/posts/1?x=1');
  });
  it('rejects external and protocol-relative targets', () => {
    for (const bad of [
      null,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      expect(safeNextPath(bad)).toBe('/');
    }
  });
});

describe('signupLabels', () => {
  it('asks for consent only when both the terms and the privacy policy are published', () => {
    expect(signupLabels({ terms: true, privacy: true }).submit).toBe(
      '利用規約とプライバシーポリシーに同意して登録',
    );
    expect(signupLabels({ terms: true, privacy: true }).github).toContain('同意して GitHub で登録');
    for (const legal of [
      undefined,
      { terms: false, privacy: false },
      { terms: true, privacy: false },
      { terms: false, privacy: true },
    ]) {
      expect(signupLabels(legal)).toEqual({ submit: '登録する', github: 'GitHub で登録' });
    }
  });
});
