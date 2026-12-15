import type { LegalKind } from '@m-ai-blog/core';
import { requestNotFound } from 'waku/router/server';
import { formatDate } from '../../lib/format.ts';
import { getServices } from '../../lib/site-server.ts';

/** /terms and /privacy: Markdown set by the instance admin, rendered and sanitized like posts. */
export async function LegalPage({ kind }: { kind: LegalKind }) {
  const doc = await getServices().site.getLegalDocument(kind);
  if (!doc) {
    requestNotFound();
    return null;
  }
  return (
    <article className="post legal-page">
      <title>{doc.title}</title>
      {doc.updatedAt && <p className="muted small">最終更新: {formatDate(doc.updatedAt)}</p>}
      <div className="md-body" dangerouslySetInnerHTML={{ __html: doc.html }} />
    </article>
  );
}
