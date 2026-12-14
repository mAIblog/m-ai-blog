import type { MarkdownIt } from 'markdown-it';

const BR_RE = /^<br\s*\/?>/i;

/** Allows a literal <br> (common in Zenn tables) even though raw HTML is disabled. */
export function brPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('autolink', 'html_br', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x3c /* < */) return false;
    const m = BR_RE.exec(state.src.slice(state.pos, state.pos + 8));
    if (!m) return false;
    if (!silent) state.push('hardbreak', 'br', 0);
    state.pos += m[0].length;
    return true;
  });
}
