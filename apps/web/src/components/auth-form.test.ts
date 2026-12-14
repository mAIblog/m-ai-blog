import { describe, expect, it } from 'vite-plus/test';
import { safeNextPath } from './auth-form';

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
