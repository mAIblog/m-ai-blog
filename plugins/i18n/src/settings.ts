import { z } from 'zod';
import { normalizeLocale } from './locales.ts';

const locale = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .refine((value) => normalizeLocale(value) !== null, {
    message: 'BCP 47 の言語タグで指定してください',
  });

export const settingsSchema = z.object({
  defaultLocale: locale.default('ja').meta({
    title: '既定の言語',
    description: '言語を設定していない記事の言語 (BCP 47 の言語タグ。例: ja, en, zh-Hant)。',
  }),
  locales: z.array(locale).max(50).default(['ja', 'en']).meta({
    title: '翻訳に使える言語',
    description:
      '翻訳バージョンを作れる言語 (1 行に 1 つ)。空にするとすべての言語タグを受け付けます。',
  }),
});

export type I18nSettings = z.output<typeof settingsSchema>;

export const PLUGIN_NAME = 'i18n';
export const PLUGIN_VERSION = '0.1.0';
