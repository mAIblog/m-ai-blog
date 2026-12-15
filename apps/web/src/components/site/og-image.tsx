/** og:image of a page with its size and alt text (twitter:card is set by the layout). */
export function OgImageMeta({ src, alt }: { src: string; alt: string }) {
  return (
    <>
      <meta property="og:image" content={src} />
      <meta property="og:image:type" content="image/png" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={alt} />
    </>
  );
}
