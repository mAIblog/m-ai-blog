import type { PublicContactForm } from '@m-ai-blog/core';
import { ContactForm } from './contact-form.tsx';

/**
 * /contact and /@handle/contact. The notice says plainly whom the form reaches, so visitors do not
 * mistake a blog's form for the instance operator's (or the other way round).
 */
export function ContactPage({ form }: { form: PublicContactForm }) {
  const blog = form.blog;
  const title = blog ? `${blog.title} へのお問い合わせ` : `${form.siteName} 運営者へのお問い合わせ`;
  const action = blog ? `/api/contact/blogs/${encodeURIComponent(blog.handle)}` : '/api/contact';
  return (
    <section className="contact-page">
      <title>{title}</title>
      <meta name="robots" content="noindex" />
      <h1 className="page-title">{title}</h1>
      <div className="contact-notice" role="note">
        {blog ? (
          <p>
            このフォームは、ブログ「{blog.title}
            」の著者への問い合わせ用です。このサイト (mAIblog インスタンス)
            の運営者への問い合わせではありません。
            {form.instanceFormOpen && (
              <>
                {' '}
                サイトの運営者への問い合わせは<a href="/contact">運営者の問い合わせフォーム</a>
                からどうぞ。
              </>
            )}
          </p>
        ) : (
          <p>
            このフォームは、この mAIblog
            インスタンスの運営者への問い合わせ用です。各ブログの記事や著者への問い合わせは受け付けていません。
          </p>
        )}
      </div>
      <p className="muted small">
        送信には Cloudflare Turnstile による確認が必要です。入力した内容は、受け取る人へのメールや
        Webhook で届けたあと、このサイトには保存しません。
      </p>
      <ContactForm action={action} siteKey={form.siteKey} />
    </section>
  );
}
