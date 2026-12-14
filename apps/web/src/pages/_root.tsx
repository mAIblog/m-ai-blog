import type { ReactNode } from 'react';
import { readCookie } from '../lib/site-server.ts';

// data-theme comes from the color mode cookie so the first paint already matches.
export default async function Root({ children }: { children: ReactNode }) {
  const mode = readCookie('mb-color-mode');
  const theme = mode === 'light' || mode === 'dark' ? mode : undefined;
  return (
    <html lang="ja" data-theme={theme}>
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
