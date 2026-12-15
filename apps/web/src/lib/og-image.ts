// Per-page og:image (OGP Worker, see apps/ogp). Pages that draw their own image tell the layout
// not to add the site-wide one, so crawlers see a single og:image.

const POST_PATH = /^\/@[^/]+\/[^/]+\/?$/;
const BLOG_PATH = /^\/@[^/]+\/?$/;

/** Whether the page at pathname emits its own og:image (only when the OGP Worker is bound). */
export function pageOwnsOgImage(pathname: string, ogpEnabled: boolean): boolean {
  if (!ogpEnabled) return false;
  return BLOG_PATH.test(pathname) || (POST_PATH.test(pathname) && !pathname.endsWith('.xml'));
}
