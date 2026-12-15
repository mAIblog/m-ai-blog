'use client';

import { useEffect, useRef, useState } from 'react';
import type { TocEntry } from '../../lib/toc.ts';

/** Keep in sync with the wide-screen media query of .toc in styles/site.css. */
const WIDE = '(min-width: 68.75rem)';
/** A heading becomes current once its top passes this fraction of the viewport height. */
const ACTIVE_LINE = 0.3;

/**
 * Table of contents of an article: a sticky sidebar on wide screens, a collapsed <details>
 * above the body on narrow ones. Plain links, so it works without JavaScript; with it the
 * heading being read is marked with aria-current.
 */
export function ArticleToc({ items }: { items: TocEntry[] }) {
  const [active, setActive] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  // On wide screens the sidebar is always open (CSS also shows it before hydration).
  useEffect(() => {
    const details = detailsRef.current;
    if (!details) return;
    const wide = window.matchMedia(WIDE);
    const sync = () => {
      if (wide.matches) details.open = true;
    };
    sync();
    wide.addEventListener('change', sync);
    return () => wide.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const headings = items
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);
    if (headings.length === 0 || typeof IntersectionObserver === 'undefined') return;
    const update = () => {
      const line = window.innerHeight * ACTIVE_LINE;
      let current: string | null = null;
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top > line) break;
        current = heading.id;
      }
      // At the very bottom the last headings may never reach the line.
      const doc = document.documentElement;
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 2) {
        current = headings.at(-1)!.id;
      }
      setActive(current);
    };
    const observer = new IntersectionObserver(update, {
      rootMargin: `0px 0px -${Math.round((1 - ACTIVE_LINE) * 100)}% 0px`,
    });
    for (const heading of headings) observer.observe(heading);
    update();
    return () => observer.disconnect();
  }, [items]);

  // Keep the current entry visible when the sidebar itself scrolls.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !active || nav.scrollHeight <= nav.clientHeight) return;
    const link = nav.querySelector<HTMLElement>('[aria-current]');
    if (!link) return;
    const box = nav.getBoundingClientRect();
    const rect = link.getBoundingClientRect();
    if (rect.top < box.top) nav.scrollTop -= box.top - rect.top + 16;
    else if (rect.bottom > box.bottom) nav.scrollTop += rect.bottom - box.bottom + 16;
  }, [active]);

  const onNavigate = () => {
    const details = detailsRef.current;
    if (details && !window.matchMedia(WIDE).matches) details.open = false;
  };

  return (
    <nav className="toc" aria-label="目次" ref={navRef}>
      <details className="toc-details" ref={detailsRef}>
        <summary className="toc-title">目次</summary>
        <ol className="toc-list">
          {items.map((item) => (
            <li key={item.id} className={`toc-l${item.level}`}>
              <a
                href={`#${item.id}`}
                aria-current={active === item.id ? 'location' : undefined}
                onClick={onNavigate}
              >
                {item.text}
              </a>
            </li>
          ))}
        </ol>
      </details>
    </nav>
  );
}
