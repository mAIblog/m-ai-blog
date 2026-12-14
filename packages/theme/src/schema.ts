import { z } from 'zod';

export const COLOR_TOKENS = [
  'bg',
  'surface',
  'text',
  'textMuted',
  'heading',
  'border',
  'accent',
  'accentText',
  'link',
  'linkHover',
  'codeBg',
] as const;

export type ColorToken = (typeof COLOR_TOKENS)[number];
export type ColorPalette = Record<ColorToken, string>;

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION_COLOR = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[-+0-9.%\s,/a-z]*\)$/i;
const NAMED_COLOR = /^[a-z]{3,24}$/i;
const LENGTH = /^(?:0|\d{1,4}(?:\.\d{1,4})?(?:px|rem|em|ch|vw|vh|%))$/;
const FONT_FAMILY = /^[\p{L}\p{N} ,'"_.-]{1,200}$/u;

/** Accepts hex, functional (rgb/hsl/oklch/...) and named colors; nothing that could escape a declaration. */
export const isSafeCssColor = (value: string): boolean => {
  const v = value.trim();
  if (v.length === 0 || v.length > 64) return false;
  if (FUNCTION_COLOR.test(v)) return !/url|expression|var|attr/i.test(v);
  return HEX_COLOR.test(v) || NAMED_COLOR.test(v);
};

const balancedQuotes = (v: string) =>
  (v.match(/"/g)?.length ?? 0) % 2 === 0 && (v.match(/'/g)?.length ?? 0) % 2 === 0;

export const cssColorSchema = z.string().trim().refine(isSafeCssColor, 'invalid CSS color');
export const cssLengthSchema = z.string().trim().regex(LENGTH, 'invalid CSS length');
export const fontFamilySchema = z
  .string()
  .trim()
  .regex(FONT_FAMILY, 'invalid font-family list')
  .refine(balancedQuotes, 'unbalanced quotes');

const palette = z.object(
  Object.fromEntries(COLOR_TOKENS.map((k) => [k, cssColorSchema.optional()])) as Record<
    ColorToken,
    z.ZodOptional<typeof cssColorSchema>
  >,
);

export const tokensSchema = z.object({
  color: z
    .object({
      light: palette.default({}),
      dark: palette.default({}),
    })
    .default({ light: {}, dark: {} }),
  font: z
    .object({
      body: fontFamilySchema.optional(),
      heading: fontFamilySchema.optional(),
      mono: fontFamilySchema.optional(),
    })
    .default({}),
  radius: z
    .object({
      sm: cssLengthSchema.optional(),
      md: cssLengthSchema.optional(),
      lg: cssLengthSchema.optional(),
    })
    .default({}),
  spacing: z.object({ unit: cssLengthSchema.optional() }).default({}),
  contentWidth: cssLengthSchema.optional(),
});

export const LIST_LAYOUTS = ['list', 'cards', 'magazine'] as const;
export const HEADER_LAYOUTS = ['simple', 'centered'] as const;
export const COLOR_SCHEMES = ['auto', 'light-only', 'dark-only'] as const;

export const ASSET_PATH =
  /^assets\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,8}$/;

export const ASSET_TYPES = {
  font: { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' },
  image: {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
  },
  css: { css: 'text/css' },
} as const;

export type ThemeAssetType = keyof typeof ASSET_TYPES;

export const assetSchema = z
  .object({
    path: z.string().regex(ASSET_PATH, 'asset path must be assets/<name>.<ext>').max(200),
    type: z.enum(['font', 'image', 'css']),
    font: z
      .object({
        family: z
          .string()
          .trim()
          .regex(/^[\p{L}\p{N} _-]{1,80}$/u),
        weight: z
          .string()
          .regex(/^(?:normal|bold|\d{3}(?: \d{3})?)$/)
          .default('normal'),
        style: z.enum(['normal', 'italic']).default('normal'),
      })
      .optional(),
  })
  .refine(
    (a) => {
      const ext = a.path.split('.').at(-1)!.toLowerCase();
      return ext in ASSET_TYPES[a.type];
    },
    { message: 'file extension does not match the asset type' },
  );

export const THEME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const manifestSchema = z.object({
  id: z.string().regex(THEME_ID, 'id must be lowercase letters, digits and dashes').optional(),
  name: z.string().trim().min(1).max(80),
  version: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z.+-]{1,32}$/)
    .default('0.0.0'),
  author: z.string().trim().max(120).optional(),
  license: z.string().trim().max(60).optional(),
  description: z.string().trim().max(500).optional(),
  scheme: z.enum(COLOR_SCHEMES).default('auto'),
  tokens: tokensSchema.default({
    color: { light: {}, dark: {} },
    font: {},
    radius: {},
    spacing: {},
  }),
  layout: z
    .object({
      list: z.enum(LIST_LAYOUTS).default('list'),
      header: z.enum(HEADER_LAYOUTS).default('simple'),
    })
    .default({ list: 'list', header: 'simple' }),
  assets: z.array(assetSchema).max(50).default([]),
});

export type ThemeManifestInput = z.input<typeof manifestSchema>;
export type ThemeManifest = z.output<typeof manifestSchema> & { id: string };
export type ThemeTokens = z.output<typeof tokensSchema>;
export type ThemeAsset = z.output<typeof assetSchema>;
export type ListLayout = (typeof LIST_LAYOUTS)[number];
export type HeaderLayout = (typeof HEADER_LAYOUTS)[number];
export type ColorScheme = (typeof COLOR_SCHEMES)[number];
