/**
 * Contrast check for a blog's accent color (WCAG 2.x relative luminance). The accent is used for
 * borders, outlines and button backgrounds on the page background, in light and dark mode alike
 * (the override is one color for both), so it is compared with both backgrounds of the default
 * theme. 3:1 is the WCAG minimum for non-text UI parts.
 */

export const ACCENT_MIN_CONTRAST = 3;

/** Backgrounds of the built-in default theme (packages/theme/src/builtin.ts). */
export const DEFAULT_BACKGROUNDS = { light: '#efeeeb', dark: '#1f2023' } as const;

type Rgb = [number, number, number];

/** #rgb, #rgba, #rrggbb or #rrggbbaa (alpha ignored); null for anything else. */
export function parseHexColor(value: string): Rgb | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!m) return null;
  let hex = m[1]!;
  if (hex.length <= 4) hex = hex.replace(/./g, (c) => c + c);
  return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

const channel = (v: number): number => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb): number =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export interface AccentContrast {
  light: number;
  dark: number;
  /** Below ACCENT_MIN_CONTRAST on one of the backgrounds. */
  low: ('light' | 'dark')[];
}

/** null when the color is not a hex color (named / functional colors are not checked). */
export function accentContrast(color: string): AccentContrast | null {
  const rgb = parseHexColor(color);
  if (!rgb) return null;
  const light = contrastRatio(rgb, parseHexColor(DEFAULT_BACKGROUNDS.light)!);
  const dark = contrastRatio(rgb, parseHexColor(DEFAULT_BACKGROUNDS.dark)!);
  const low: ('light' | 'dark')[] = [];
  if (light < ACCENT_MIN_CONTRAST) low.push('light');
  if (dark < ACCENT_MIN_CONTRAST) low.push('dark');
  return { light, dark, low };
}
