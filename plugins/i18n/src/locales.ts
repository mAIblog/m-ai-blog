/** Canonical BCP 47 form of a language tag (e.g. "EN-us" -> "en-US"), or null when invalid. */
export function normalizeLocale(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 35) return null;
  try {
    const [canonical] = Intl.getCanonicalLocales(trimmed);
    return canonical ?? null;
  } catch {
    return null;
  }
}

/** Slug suffix of a locale ("zh-Hant" -> "zh-hant"). */
export const localeSlugPart = (locale: string): string => locale.toLowerCase();
