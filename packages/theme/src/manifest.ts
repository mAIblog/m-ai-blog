import { ThemeError } from './errors.ts';
import { manifestSchema, THEME_ID, type ThemeManifest } from './schema.ts';

const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** Validates theme.json. The id falls back to a slug of the name. */
export function parseManifest(input: unknown): ThemeManifest {
  const result = manifestSchema.safeParse(input);
  if (!result.success) {
    throw new ThemeError('invalid_manifest', 'theme.json is invalid', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const manifest = result.data;
  const id = manifest.id ?? slugify(manifest.name);
  if (!THEME_ID.test(id)) {
    throw new ThemeError('invalid_manifest', 'theme.json needs an "id" (a-z, 0-9, -)', {
      issues: [{ path: 'id', message: 'required when the name has no latin characters' }],
    });
  }
  const seen = new Set<string>();
  for (const asset of manifest.assets) {
    if (seen.has(asset.path)) {
      throw new ThemeError('invalid_manifest', `duplicate asset ${asset.path}`);
    }
    seen.add(asset.path);
    if (asset.type === 'font' && !asset.font) {
      throw new ThemeError('invalid_manifest', `font asset ${asset.path} needs "font.family"`);
    }
  }
  return { ...manifest, id };
}
