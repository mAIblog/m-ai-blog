'use client';

import { createContext, useContext } from 'react';

/** Whether a plugin provides translation groups (i18n); set by the dashboard layout. */
export const TranslationsContext = createContext(false);

export const useTranslations = (): boolean => useContext(TranslationsContext);
