'use client';

import { useEffect, useMemo, useState } from 'react';
import '@m-ai-blog/markdown/styles.css';
import { visibleToc } from '../../lib/toc.ts';
import { fenceRenderersFor, useFencePlugins } from './fence-plugins-context.ts';

interface Rendered {
  html: string;
  warnings: Array<{ message: string; line?: number }>;
}

/**
 * Renders Markdown in the browser with packages/markdown, debounced. With `toc` set, lists the
 * table of contents the article page would show (same rule: off, or fewer than 2 headings, hides it).
 * Fences of enabled plugins with a browser renderer (kumihimo) are drawn as on save.
 */
export function MarkdownPreview({
  source,
  delayMs = 300,
  toc,
}: {
  source: string;
  delayMs?: number;
  toc?: boolean;
}) {
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fencePlugins = useFencePlugins();
  const tocItems = useMemo(
    () => (rendered && toc !== undefined ? visibleToc(rendered.html, toc) : []),
    [rendered, toc],
  );

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const [{ renderMarkdown }, { getShikiHighlighter }, fences] = await Promise.all([
            import('@m-ai-blog/markdown'),
            import('@m-ai-blog/markdown/shiki'),
            fenceRenderersFor(source, fencePlugins),
          ]);
          const result = await renderMarkdown(source, {
            highlighter: getShikiHighlighter(),
            internalOrigins: [window.location.origin],
            docId: 'preview',
            fences,
          });
          if (!cancelled) {
            setRendered({ html: result.html, warnings: result.warnings });
            setError(null);
          }
        } catch (e) {
          if (!cancelled) setError(e instanceof Error ? e.message : String(e));
        }
      })();
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, delayMs, fencePlugins]);

  if (error) return <p className="dash-error">プレビューに失敗しました: {error}</p>;
  if (!rendered) return <p className="dash-muted dash-small">プレビューを準備しています…</p>;
  return (
    <>
      {rendered.warnings.length > 0 && (
        <ul className="editor-warnings">
          {rendered.warnings.map((w, i) => (
            <li key={i}>
              {w.line ? `${w.line} 行目: ` : ''}
              {w.message}
            </li>
          ))}
        </ul>
      )}
      {tocItems.length > 0 && (
        <nav className="editor-preview-toc" aria-label="目次">
          <p className="editor-preview-toc-title">目次</p>
          <ul>
            {tocItems.map((item) => (
              <li key={item.id} data-level={item.level}>
                {item.text}
              </li>
            ))}
          </ul>
        </nav>
      )}
      {/* The HTML is sanitized by packages/markdown. */}
      <div className="md-body" dangerouslySetInnerHTML={{ __html: rendered.html }} />
    </>
  );
}
