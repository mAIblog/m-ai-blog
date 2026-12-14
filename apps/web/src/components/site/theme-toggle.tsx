'use client';

import { useState } from 'react';

type Mode = 'system' | 'light' | 'dark';

const NEXT: Record<Mode, Mode> = { system: 'light', light: 'dark', dark: 'system' };
const LABEL: Record<Mode, string> = { system: '自動', light: 'ライト', dark: 'ダーク' };

export const COLOR_MODE_COOKIE = 'mb-color-mode';

/** Cycles system → light → dark; stored in a cookie so the server renders data-theme. */
export function ThemeToggle({ initial }: { initial: Mode }) {
  const [mode, setMode] = useState<Mode>(initial);

  const apply = (next: Mode) => {
    setMode(next);
    const root = document.documentElement;
    if (next === 'system') delete root.dataset.theme;
    else root.dataset.theme = next;
    document.cookie = `${COLOR_MODE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => apply(NEXT[mode])}
      aria-label={`表示モード: ${LABEL[mode]}(クリックで切り替え)`}
      title={`表示モード: ${LABEL[mode]}`}
    >
      <span aria-hidden="true" className={`theme-toggle-icon is-${mode}`} />
      <span className="theme-toggle-label">{LABEL[mode]}</span>
    </button>
  );
}
