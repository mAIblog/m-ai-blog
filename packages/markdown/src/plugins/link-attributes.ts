import type { MarkdownIt } from 'markdown-it';
import { isRenderEnv } from '../types.ts';

const EXTERNAL_REL = 'nofollow noopener noreferrer';

export function isInternalUrl(href: string, internalOrigins: readonly string[]): boolean {
  try {
    return internalOrigins.includes(new URL(href).origin);
  } catch {
    return false;
  }
}

/** External http(s) links open in a new tab with rel="nofollow noopener noreferrer". */
export function linkAttributesPlugin(md: MarkdownIt): void {
  const fallback = md.renderer.rules.link_open;
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    const href = String(token.attrGet('href') ?? '');
    const internal = isRenderEnv(env) ? env.internalOrigins : [];
    if (/^https?:\/\//i.test(href) && !isInternalUrl(href, internal)) {
      token.attrSet('target', '_blank');
      token.attrSet('rel', EXTERNAL_REL);
    }
    return fallback
      ? fallback(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
  };
}

export { EXTERNAL_REL };
