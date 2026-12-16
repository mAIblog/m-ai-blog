import type { FenceRenderer } from '@m-ai-blog/markdown';
import { renderKumihimo } from './render.ts';

/** The kumihimo fence renderer; also loaded by the editor preview in the browser. */
export const kumihimoFences: FenceRenderer[] = [
  { langs: ['kumihimo', 'khm'], render: renderKumihimo },
];
