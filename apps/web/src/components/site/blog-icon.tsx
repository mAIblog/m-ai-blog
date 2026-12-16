import type { BlogAppearance } from '@m-ai-blog/core';

/**
 * The blog's icon. With a dark-mode icon, both are rendered and the same .logo-light /
 * .logo-dark switch as the site logo shows one of them (prefers-color-scheme and data-theme).
 */
export function BlogIcon({
  appearance,
  className,
}: {
  appearance: Pick<BlogAppearance, 'iconUrl' | 'iconDarkUrl'> | null;
  className: string;
}) {
  if (!appearance?.iconUrl) return null;
  if (!appearance.iconDarkUrl) return <img className={className} src={appearance.iconUrl} alt="" />;
  return (
    <>
      <img className={`${className} logo-light`} src={appearance.iconUrl} alt="" />
      <img className={`${className} logo-dark`} src={appearance.iconDarkUrl} alt="" />
    </>
  );
}
