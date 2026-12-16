import type { Diagnostic } from '@love-rox/kumihimo-core';
import type { FenceRenderContext } from '@m-ai-blog/markdown';

/** Longer sources are left as code: layout cost grows with the drawing. */
export const MAX_SOURCE_LENGTH = 20_000;
/** Diagnostics reported per block; the rest are summarised. */
const MAX_WARNINGS = 5;

const randomId = (): string => {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * Gives the ids of one drawing a prefix of their own. Two diagrams on a page (or the light
 * and dark copies of one) would otherwise share marker ids, and a reference that resolves
 * into the hidden copy draws no arrowheads in some browsers.
 */
export function scopeIds(svg: string, prefix: string): string {
  return svg
    .replace(/\bid="([^"]+)"/g, (_m, id: string) => `id="${prefix}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_m, id: string) => `url(#${prefix}${id})`);
}

function report(diagnostics: readonly Diagnostic[], ctx: FenceRenderContext): void {
  const shown = diagnostics.filter((d) => d.severity !== 'info').slice(0, MAX_WARNINGS);
  for (const d of shown) ctx.warn(`kumihimo ${d.severity}[${d.code}]: ${d.message}`);
  const rest = diagnostics.filter((d) => d.severity !== 'info').length - shown.length;
  if (rest > 0) ctx.warn(`kumihimo: ほかに ${rest} 件の指摘があります`);
}

/**
 * A kumihimo block as a figure with a light and a dark drawing (the page shows the one that
 * matches its colour scheme). A theme pinned in the source gives a single drawing.
 */
export async function renderKumihimo(
  code: string,
  ctx: FenceRenderContext,
): Promise<string | null> {
  if (code.length > MAX_SOURCE_LENGTH) {
    ctx.warn(`kumihimo: 図が大きすぎるため描きませんでした (${MAX_SOURCE_LENGTH} 文字まで)`);
    return null;
  }
  // Loaded on first use: the layout engine (elkjs) is large, and most posts have no diagram.
  const { buildModel, layoutDiagram, loadDocument, renderSvg } =
    await import('@love-rox/kumihimo-core');
  // Without a resolver every `use` is reported as unresolved: a post has no files to import.
  const loaded = await loadDocument(code, { locale: 'ja' });
  const built = buildModel(loaded.document, { locale: 'ja' });
  report([...loaded.diagnostics, ...built.diagnostics], ctx);

  const { diagram } = built;
  const layout = await layoutDiagram(diagram);
  const id = randomId();
  const draw = (theme: 'light' | 'dark') =>
    scopeIds(renderSvg(diagram, layout, { theme, locale: 'ja' }), `khm-${id}-${theme}-`);

  if (diagram.options['theme']) {
    return `<figure class="kumihimo">${draw('light')}</figure>`;
  }
  return (
    `<figure class="kumihimo kumihimo-themed">` +
    `<div class="kumihimo-light">${draw('light')}</div>` +
    `<div class="kumihimo-dark">${draw('dark')}</div>` +
    `</figure>`
  );
}
