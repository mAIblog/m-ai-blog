'use client';

import { useEffect, useState } from 'react';
import '@m-ai-blog/markdown/styles.css';

interface Rendered {
  html: string;
  warnings: Array<{ message: string; line?: number }>;
}

/** Renders Markdown in the browser with packages/markdown, debounced. */
export function MarkdownPreview({ source, delayMs = 300 }: { source: string; delayMs?: number }) {
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const [{ renderMarkdown }, { getShikiHighlighter }] = await Promise.all([
            import('@m-ai-blog/markdown'),
            import('@m-ai-blog/markdown/shiki'),
          ]);
          const result = await renderMarkdown(source, {
            highlighter: getShikiHighlighter(),
            internalOrigins: [window.location.origin],
            docId: 'preview',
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
  }, [source, delayMs]);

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
      {/* The HTML is sanitized by packages/markdown. */}
      <div className="md-body" dangerouslySetInnerHTML={{ __html: rendered.html }} />
    </>
  );
}
