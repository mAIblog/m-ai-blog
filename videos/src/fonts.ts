import { cancelRender, continueRender, delayRender, staticFile } from 'remotion';

const WEIGHTS = [300, 500, 700] as const;
let started = false;

/** Loads Barlow Condensed from public/fonts (copied from apps/web/public/fonts) before any frame is captured. */
export function loadFonts(): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  const handle = delayRender('Loading Barlow Condensed');
  Promise.all(
    WEIGHTS.map(async (weight) => {
      const face = new FontFace(
        'Barlow Condensed',
        `url(${staticFile(`fonts/barlow-condensed-latin-${weight}.woff2`)}) format('woff2')`,
        { weight: String(weight) },
      );
      document.fonts.add(await face.load());
    }),
  )
    .then(() => continueRender(handle))
    .catch((error: unknown) => cancelRender(error));
}
