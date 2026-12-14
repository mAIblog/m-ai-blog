import { parseManifest } from './manifest.ts';
import type { ColorPalette, ThemeManifest } from './schema.ts';

const BODY_FONT =
  'system-ui, -apple-system, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
const HEADING_FONT = '"Barlow Condensed", ' + BODY_FONT;
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** Brand palette (docs/brand): sumi gray #2b2d31 on #efeeeb. */
export const DEFAULT_LIGHT: ColorPalette = {
  bg: '#efeeeb',
  surface: '#f7f6f4',
  text: '#2b2d31',
  textMuted: '#6b6d72',
  heading: '#2b2d31',
  border: '#d8d6d1',
  accent: '#2b2d31',
  accentText: '#efeeeb',
  link: '#44597a',
  linkHover: '#2b2d31',
  codeBg: '#e5e3df',
};

export const DEFAULT_DARK: ColorPalette = {
  bg: '#1f2023',
  surface: '#26282c',
  text: '#d6d5d1',
  textMuted: '#97989c',
  heading: '#efeeeb',
  border: '#393b40',
  accent: '#efeeeb',
  accentText: '#2b2d31',
  link: '#a7b8d0',
  linkHover: '#efeeeb',
  codeBg: '#2b2d31',
};

export const DEFAULT_TOKENS = {
  font: { body: BODY_FONT, heading: HEADING_FONT, mono: MONO_FONT },
  radius: { sm: '4px', md: '8px', lg: '14px' },
  spacing: { unit: '1rem' },
  contentWidth: '46rem',
} as const;

export const DEFAULT_THEME_ID = 'default';

export const defaultTheme: ThemeManifest = parseManifest({
  id: DEFAULT_THEME_ID,
  name: 'mAIblog Default',
  version: '1.0.0',
  author: 'm-ai-blog',
  license: 'MIT',
  description: '墨グレーと生成りの標準テーマ。見出しは Barlow Condensed。',
  tokens: {
    color: { light: DEFAULT_LIGHT, dark: DEFAULT_DARK },
    font: DEFAULT_TOKENS.font,
    radius: DEFAULT_TOKENS.radius,
    spacing: DEFAULT_TOKENS.spacing,
    contentWidth: DEFAULT_TOKENS.contentWidth,
  },
  layout: { list: 'list', header: 'simple' },
});

const NIGHT: ColorPalette = {
  bg: '#16171a',
  surface: '#1e2024',
  text: '#cfd0cc',
  textMuted: '#8b8d92',
  heading: '#ecebe7',
  border: '#2f3136',
  accent: '#b9c4d4',
  accentText: '#16171a',
  link: '#9fb3cf',
  linkHover: '#dfe5ee',
  codeBg: '#24262b',
};

export const nightTheme: ThemeManifest = parseManifest({
  id: 'night',
  name: 'Night',
  version: '1.0.0',
  author: 'm-ai-blog',
  license: 'MIT',
  description: '暗い背景を基調にしたテーマ。カード型の一覧。',
  scheme: 'dark-only',
  tokens: {
    color: { light: NIGHT, dark: NIGHT },
    font: DEFAULT_TOKENS.font,
    radius: { sm: '3px', md: '6px', lg: '10px' },
    contentWidth: '44rem',
  },
  layout: { list: 'cards', header: 'centered' },
});

export const BUILTIN_THEMES: readonly ThemeManifest[] = [defaultTheme, nightTheme];

export const isBuiltinThemeId = (id: string): boolean => BUILTIN_THEMES.some((t) => t.id === id);

export const getBuiltinTheme = (id: string): ThemeManifest | null =>
  BUILTIN_THEMES.find((t) => t.id === id) ?? null;
