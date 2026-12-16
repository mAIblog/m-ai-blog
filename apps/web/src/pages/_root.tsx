import type { ReactNode } from 'react';
import { documentLanguage } from '../lib/seo-server.ts';
import { readCookie } from '../lib/site-server.ts';

// data-theme comes from the color mode cookie so the first paint already matches. lang is the
// language of the shown post version (a translation is not Japanese), else the site language.
export default async function Root({ children }: { children: ReactNode }) {
  const mode = readCookie('mb-color-mode');
  const theme = mode === 'light' || mode === 'dark' ? mode : undefined;
  const lang = await documentLanguage();
  return (
    <html lang={lang} data-theme={theme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body>{children}</body>
    </html>
  );
}

export const getConfig = async () => {
  return { render: 'dynamic' } as const;
};
