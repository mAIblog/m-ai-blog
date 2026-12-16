import { describe, expect, it } from 'vite-plus/test';
import { accentContrast, contrastRatio, parseHexColor } from './accent-contrast.ts';

describe('accent contrast', () => {
  it('parses short and long hex colors', () => {
    expect(parseHexColor('#fff')).toEqual([255, 255, 255]);
    expect(parseHexColor('#336699')).toEqual([0x33, 0x66, 0x99]);
    expect(parseHexColor('#33669980')).toEqual([0x33, 0x66, 0x99]);
    expect(parseHexColor('red')).toBeNull();
    expect(parseHexColor('oklch(0.6 0.1 200)')).toBeNull();
  });

  it('computes WCAG contrast ratios', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrastRatio([255, 255, 255], [255, 255, 255])).toBe(1);
  });

  it('flags colors that vanish on the light or the dark background', () => {
    // Mid tones read on both.
    expect(accentContrast('#3b82f6')?.low).toEqual([]);
    // Near white disappears on the light background, near black on the dark one.
    expect(accentContrast('#f5f5f5')?.low).toEqual(['light']);
    expect(accentContrast('#202124')?.low).toEqual(['dark']);
    expect(accentContrast('rebeccapurple')).toBeNull();
  });
});
