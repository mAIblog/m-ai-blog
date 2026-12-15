import type { Theme } from './protocol.ts';

/** Colors of design B (signage). light follows the brand (sumi #2b2d31 on #efeeeb). */
export interface Palette {
  band: string;
  bandText: string;
  bg: string;
  title: string;
  muted: string;
  bar: string;
}

export const PALETTES: Record<Theme, Palette> = {
  light: {
    band: '#2b2d31',
    bandText: '#efeeeb',
    bg: '#efeeeb',
    title: '#2b2d31',
    muted: '#6b6d72',
    bar: '#2b2d31',
  },
  // Night theme: darker bands around the night background, the accent on the bar.
  night: {
    band: '#0e0f11',
    bandText: '#ecebe7',
    bg: '#1e2024',
    title: '#ecebe7',
    muted: '#8b8d92',
    bar: '#b9c4d4',
  },
};
