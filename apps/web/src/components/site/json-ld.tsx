import { serializeJsonLd } from '../../lib/seo.ts';

/** Structured data (schema.org JSON-LD); the JSON is escaped so it cannot close the element. */
export function JsonLd({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
