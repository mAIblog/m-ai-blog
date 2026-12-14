// Extension point for UI strings. The site UI is Japanese only for now; plugins and themes
// can already ship catalogs so that a later locale switch has somewhere to look things up.

/** locale -> message key -> text. Text may contain {name} placeholders. */
export type MessageCatalog = Record<string, Record<string, string>>;

export type MessageParams = Record<string, string | number>;

export interface Translator {
  /** The text of key in locale (falls back to the base language, then the default locale). */
  t(key: string, params?: MessageParams, locale?: string): string;
  /** Locales that have at least one message. */
  readonly locales: readonly string[];
}

/** Declares a catalog (identity function, for type checking and readability). */
export function defineMessages<T extends MessageCatalog>(catalog: T): T {
  return catalog;
}

/** Later catalogs override earlier ones key by key. */
export function mergeMessages(...catalogs: Array<MessageCatalog | undefined>): MessageCatalog {
  const merged: MessageCatalog = {};
  for (const catalog of catalogs) {
    for (const [locale, messages] of Object.entries(catalog ?? {})) {
      merged[locale] = { ...merged[locale], ...messages };
    }
  }
  return merged;
}

const interpolate = (text: string, params: MessageParams | undefined): string =>
  params
    ? text.replace(/\{(\w+)\}/g, (whole, name: string) =>
        name in params ? String(params[name]) : whole,
      )
    : text;

/** Looks keys up in the catalog; an unknown key returns the key itself. */
export function createTranslator(
  catalog: MessageCatalog,
  options: { defaultLocale?: string } = {},
): Translator {
  const defaultLocale = options.defaultLocale ?? 'ja';
  const candidates = (locale: string): string[] => {
    const list = [locale];
    const base = locale.split('-')[0];
    if (base && base !== locale) list.push(base);
    if (!list.includes(defaultLocale)) list.push(defaultLocale);
    return list;
  };
  return {
    locales: Object.keys(catalog),
    t(key, params, locale = defaultLocale) {
      for (const candidate of candidates(locale)) {
        const text = catalog[candidate]?.[key];
        if (text !== undefined) return interpolate(text, params);
      }
      return key;
    },
  };
}
