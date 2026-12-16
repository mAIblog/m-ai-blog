import { definePlugin } from '@m-ai-blog/plugin-sdk';
import { renderKumihimo } from './render.ts';

/**
 * kumihimo (https://kumihimo.love-rox.cc): AV signal flow diagrams written as text.
 * Fenced blocks labelled `kumihimo` or `khm` become SVG drawings when the post is saved.
 */
export const kumihimo = definePlugin({
  name: 'kumihimo',
  version: '0.1.0',
  title: 'kumihimo 系統図',
  description:
    '```kumihimo (または ```khm) のコードブロックを、AV 機器の系統図 (SVG) として表示します。配線の誤りは保存時の警告に出ます。',
  fences: [{ langs: ['kumihimo', 'khm'], render: renderKumihimo }],
});
