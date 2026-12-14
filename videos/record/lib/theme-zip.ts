import { strToU8, zipSync } from 'fflate';

/** A small importable theme (theme.json + theme.css, no assets) for the theme scene. */
export function demoThemeZip(): Uint8Array {
  const manifest = {
    id: 'yozakura',
    name: '夜桜',
    version: '1.0.0',
    author: 'mAIblog demo',
    license: 'CC0-1.0',
    description: '桜色のアクセントと、夜の落ち着いた背景のテーマ。',
    scheme: 'auto',
    tokens: {
      color: {
        light: {
          bg: '#fbf6f7',
          surface: '#ffffff',
          text: '#2d2a32',
          textMuted: '#6d6672',
          heading: '#3b2f3f',
          border: '#ecdfe3',
          accent: '#c2577a',
          accentText: '#ffffff',
          link: '#b04a6d',
          linkHover: '#8e3355',
          codeBg: '#f4eaee',
        },
        dark: {
          bg: '#1c1a22',
          surface: '#25222d',
          text: '#ece6ee',
          textMuted: '#a89fb0',
          heading: '#f6eef4',
          border: '#3a3442',
          accent: '#f08fb0',
          accentText: '#1c1a22',
          link: '#f4a6c1',
          linkHover: '#ffd0e0',
          codeBg: '#2c2834',
        },
      },
      radius: { sm: '6px', md: '12px', lg: '20px' },
    },
    layout: { list: 'cards', header: 'centered' },
    assets: [],
  };
  const css = `@layer theme {
  .site-header { border-bottom: 3px solid var(--mb-color-accent); }
  h1, h2 { letter-spacing: 0.02em; }
}
`;
  return zipSync({
    'theme.json': strToU8(JSON.stringify(manifest, null, 2)),
    'theme.css': strToU8(css),
  });
}
