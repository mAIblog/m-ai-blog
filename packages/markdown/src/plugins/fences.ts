import type { Token } from 'markdown-it';
import { sanitizeFenceHtml } from '../sanitize.ts';
import { pushWarning, type FenceRenderer, type RenderEnv } from '../types.ts';
import { parseFenceInfo } from './code.ts';

/** Token type of a fence that a FenceRenderer replaced. */
export const FENCE_SLOT = 'mai_fence_slot';

interface SlotMeta {
  slot: string;
}

/** Per document: fences beyond these stay as code (rendering is CPU work on save). */
export const MAX_RENDERED_FENCES = 20;
export const MAX_RENDERED_SOURCE = 100_000;

const slotTag = (slot: string): string => `<div class="mai-fence-slot-${slot}"></div>`;

/** Marks rendered fences; their HTML is put back after sanitizing (fillFenceSlots). */
export function fenceSlotPlugin(md: import('markdown-it').MarkdownIt): void {
  md.renderer.rules[FENCE_SLOT] = (tokens, idx) =>
    `${slotTag((tokens[idx]!.meta as unknown as SlotMeta).slot)}\n`;
}

const randomId = (): string => {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * Runs the fence renderers. A replaced fence becomes a slot token; the returned map holds the
 * sanitized HTML of each slot. A renderer that throws leaves its block as code, with a warning.
 */
export async function renderFences(
  tokens: Token[],
  renderers: readonly FenceRenderer[] | undefined,
  env: RenderEnv,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!renderers || renderers.length === 0) return out;
  const byLang = new Map<string, FenceRenderer>();
  for (const renderer of renderers) {
    for (const lang of renderer.langs) {
      const key = lang.toLowerCase();
      if (!byLang.has(key)) byLang.set(key, renderer);
    }
  }
  const nonce = randomId();
  let count = 0;
  let source = 0;
  // One at a time, within a per-document budget: a post full of diagrams must not make a
  // save run out of CPU time.
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'fence') continue;
    const lang = parseFenceInfo(token.info).lang.toLowerCase();
    const renderer = byLang.get(lang);
    if (!renderer) continue;
    const warn = (message: string) =>
      pushWarning(env, { code: 'fence-render', message }, token.map);
    if (count >= MAX_RENDERED_FENCES || source + token.content.length > MAX_RENDERED_SOURCE) {
      warn(
        `"${lang}" ブロックは描きませんでした (1 記事で ${MAX_RENDERED_FENCES} 個、合計 ${MAX_RENDERED_SOURCE} 文字まで)`,
      );
      continue;
    }
    count += 1;
    source += token.content.length;
    try {
      const html = await renderer.render(token.content, { lang, warn });
      if (html === null) continue;
      const slot = `${nonce}-${index}`;
      out.set(slot, sanitizeFenceHtml(html));
      token.type = FENCE_SLOT;
      token.meta = { ...(token.meta as object), slot } satisfies SlotMeta;
    } catch (error) {
      warn(
        `"${lang}" ブロックを描けませんでした: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return out;
}

const FENCE_START = '<!--mai-fence-->';
const FENCE_END = '<!--/mai-fence-->';
const FENCE_BLOCK = /<!--mai-fence-->[\s\S]*?<!--\/mai-fence-->/g;

/**
 * Puts the rendered fences into the sanitized document, between comment markers so that
 * consumers which cannot show them (ActivityPub, plain text) can find and replace them.
 */
export function fillFenceSlots(html: string, slots: Map<string, string>): string {
  let result = html;
  for (const [slot, fragment] of slots) {
    result = result.replace(slotTag(slot), () => `${FENCE_START}${fragment}${FENCE_END}`);
  }
  return result;
}

/** Replaces every rendered fence block of a document (see fillFenceSlots). */
export function replaceFenceBlocks(html: string, replacement: string): string {
  return html.replace(FENCE_BLOCK, () => replacement);
}
