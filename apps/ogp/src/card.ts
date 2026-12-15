// Design B (signage): sumi bands top and bottom, a vertical bar and the title in between.
import { LOGO_RATIO, LOGO_SVG } from './logo.ts';
import type { Palette } from './palette.ts';
import type { BlogCard, PostCard } from './protocol.ts';
import { clampText, MAX_TITLE_CHARS, phraseText, titleMetrics } from './text.ts';

export const WIDTH = 1200;
export const HEIGHT = 630;

type Style = Record<string, string | number>;
export interface Node {
  type: string;
  props: { style?: Style; children?: Array<Node | string> | Node | string; [key: string]: unknown };
}

const h = (type: string, style: Style, ...children: Array<Node | string | null | false>): Node => ({
  type,
  props: { style, children: children.filter((c): c is Node | string => c !== null && c !== false) },
});

const img = (src: string, width: number, height: number): Node => ({
  type: 'img',
  props: { src, width, height, style: { width, height } },
});

const svgUri = (svg: string): string => `data:image/svg+xml;base64,${base64(svg)}`;

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const BARLOW = '"Barlow Condensed"';
const JP = '"Noto Sans JP", "Barlow Condensed"';

const logo = (color: string, height: number): Node =>
  img(svgUri(LOGO_SVG.replaceAll('#2b2d31', color)), Math.round(height * LOGO_RATIO), height);

function topBand(c: Palette, left: Node[], label: string, value: string | null): Node {
  return h(
    'div',
    {
      display: 'flex',
      height: 84,
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0 56px',
      background: c.band,
      color: c.bandText,
    },
    h('div', { display: 'flex', alignItems: 'center', fontSize: 26, maxWidth: 820 }, ...left),
    value
      ? h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            fontFamily: BARLOW,
            fontWeight: 600,
            fontSize: 30,
            letterSpacing: '0.08em',
          },
          h('div', { fontSize: 20, marginRight: 12, opacity: 0.7 }, label),
          value,
        )
      : null,
  );
}

const handleNode = (handle: string, first: boolean): Node | null =>
  handle
    ? h(
        'div',
        {
          fontFamily: BARLOW,
          fontWeight: 500,
          fontSize: 28,
          marginLeft: first ? 0 : 18,
          opacity: 0.75,
        },
        handle,
      )
    : null;

function bottomBand(c: Palette, plates: string[]): Node {
  const plate = (t: string): Node =>
    h(
      'div',
      {
        display: 'flex',
        border: `3px solid ${c.bandText}`,
        padding: '2px 14px 0',
        marginLeft: 14,
        fontFamily: BARLOW,
        fontWeight: 700,
        fontSize: 28,
        letterSpacing: '0.06em',
        color: c.bandText,
      },
      t.toUpperCase(),
    );
  return h(
    'div',
    {
      display: 'flex',
      height: 118,
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0 56px',
      background: c.band,
    },
    logo(c.bandText, 52),
    h('div', { display: 'flex' }, ...plates.slice(0, 3).map((t) => plate(clampText(t, 18)))),
  );
}

const bar = (c: Palette): Node =>
  h('div', { width: 14, alignSelf: 'stretch', margin: '56px 36px 56px 0', background: c.bar });

function titleNode(title: string, color: string, width: number, lines: number): Node {
  const clamped = clampText(title, MAX_TITLE_CHARS);
  const m = titleMetrics(clamped);
  return h(
    'div',
    {
      display: 'block',
      lineClamp: lines,
      overflow: 'hidden',
      width,
      color,
      fontFamily: m.latin ? BARLOW : JP,
      fontWeight: 700,
      fontSize: m.fontSize,
      lineHeight: m.lineHeight,
      letterSpacing: m.latin ? 0 : '0.01em',
    },
    phraseText(clamped),
  );
}

/** The image of a post. emojiSrc: Twemoji data URI of the eye-catch emoji, when there is one. */
export function postCard(card: PostCard, c: Palette, emojiSrc: string | null): Node {
  return h(
    'div',
    {
      width: WIDTH,
      height: HEIGHT,
      display: 'flex',
      flexDirection: 'column',
      background: c.bg,
      fontFamily: JP,
    },
    topBand(
      c,
      [
        card.blogName ? h('div', { fontWeight: 700 }, clampText(card.blogName, 28)) : null,
        handleNode(card.handle, !card.blogName),
      ].filter((n): n is Node => n !== null),
      'PUBLISHED',
      card.date,
    ),
    h(
      'div',
      {
        display: 'flex',
        height: 428,
        flexShrink: 0,
        alignItems: 'center',
        padding: '0 64px 0 56px',
        overflow: 'hidden',
      },
      bar(c),
      emojiSrc ? h('div', { display: 'flex', marginRight: 32 }, img(emojiSrc, 96, 96)) : null,
      titleNode(card.title, c.title, emojiSrc ? 864 : 992, 3),
    ),
    bottomBand(c, card.topics),
  );
}

/** The image of a blog's front page: its name and description in the same frame. */
export function blogCard(card: BlogCard, c: Palette): Node {
  const description = card.description ? clampText(card.description, 120) : null;
  return h(
    'div',
    {
      width: WIDTH,
      height: HEIGHT,
      display: 'flex',
      flexDirection: 'column',
      background: c.bg,
      fontFamily: JP,
    },
    topBand(
      c,
      [handleNode(card.handle, true)].filter((n): n is Node => n !== null),
      'SINCE',
      card.since,
    ),
    h(
      'div',
      {
        display: 'flex',
        height: 428,
        flexShrink: 0,
        alignItems: 'center',
        padding: '0 64px 0 56px',
        overflow: 'hidden',
      },
      bar(c),
      h(
        'div',
        { display: 'flex', flexDirection: 'column', width: 992 },
        titleNode(card.title, c.title, 992, 2),
        description
          ? h(
              'div',
              {
                display: 'block',
                lineClamp: 2,
                overflow: 'hidden',
                marginTop: 22,
                fontWeight: 500,
                fontSize: 30,
                lineHeight: 1.5,
                color: c.muted,
              },
              phraseText(description),
            )
          : null,
      ),
    ),
    bottomBand(c, ['blog']),
  );
}
