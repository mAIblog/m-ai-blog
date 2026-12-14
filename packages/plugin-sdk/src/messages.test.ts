import { describe, expect, it } from 'vite-plus/test';
import { createTranslator, defineMessages, mergeMessages } from './messages.ts';

describe('messages', () => {
  const base = defineMessages({
    ja: { hello: 'こんにちは、{name}さん', bye: 'さようなら' },
    en: { hello: 'Hello, {name}' },
  });

  it('looks up with fallback to the base language and the default locale', () => {
    const translator = createTranslator(base);
    const t = translator.t.bind(translator);
    expect(t('hello', { name: 'A' })).toBe('こんにちは、Aさん');
    expect(t('hello', { name: 'A' }, 'en-US')).toBe('Hello, A');
    expect(t('bye', undefined, 'en')).toBe('さようなら');
    expect(t('missing', undefined, 'en')).toBe('missing');
    expect(t('hello', {}, 'en')).toBe('Hello, {name}');
  });

  it('merges catalogs, later ones winning', () => {
    const merged = mergeMessages(base, { en: { bye: 'Bye' } }, undefined);
    const translator = createTranslator(merged, { defaultLocale: 'en' });
    const t = translator.t.bind(translator);
    const { locales } = translator;
    expect(t('bye', undefined, 'fr')).toBe('Bye');
    expect(t('hello', { name: 'B' }, 'ja')).toBe('こんにちは、Bさん');
    expect(locales).toEqual(['ja', 'en']);
  });
});
