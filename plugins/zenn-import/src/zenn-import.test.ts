import {
  agentPrincipal,
  sessionPrincipal,
  type AgentToolContext,
  type JobMessage,
  type Principal,
} from '@m-ai-blog/core';
import type { PluginRuntime } from '@m-ai-blog/plugin-sdk';
import { sqlitePluginDatabase } from '@m-ai-blog/plugin-sdk/testing';
import { attachPlugins, createApp, type ServerEnv } from '@m-ai-blog/server';
import { createHarness, type Harness } from '@m-ai-blog/server/testing';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { checkAllowedUrl, SafeFetcher } from './fetcher.ts';
import { zennHtmlToMarkdown } from './html.ts';
import { findImages, localImagePath, rewriteImages } from './images.ts';
import { createZennImportPlugin } from './index.ts';
import type { JobView } from './service.ts';
import { normalizeSlug, planSlugs } from './slug.ts';
import { parseGithubUrl } from './sources/github.ts';
import { parseArticleFile, parseZennDate } from './sources/repo.ts';
import { entryPath, readArchive } from './zip.ts';

const enc = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const article = (fm: Record<string, string>, body: string) =>
  `---\n${Object.entries(fm)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n${body}`;

describe('frontmatter', () => {
  it('maps zenn-cli frontmatter to the intermediate format', () => {
    const parsed = parseArticleFile(
      'my-first-article',
      article(
        {
          title: '"はじめての記事"',
          emoji: '"🦊"',
          type: '"tech"',
          topics: '["zenn", "cloudflare"]',
          published: 'true',
          published_at: '2024-01-02 09:30',
        },
        '\n本文です\n',
      ),
      { username: 'alice' },
    );
    expect(parsed).toMatchObject({
      kind: 'article',
      slug: 'my-first-article',
      title: 'はじめての記事',
      emoji: '🦊',
      articleType: 'tech',
      topics: ['zenn', 'cloudflare'],
      published: true,
      publishedAt: '2024-01-02T00:30:00.000Z',
      originalUrl: 'https://zenn.dev/alice/articles/my-first-article',
      bodyMd: '本文です\n',
    });
    expect(parsed.warnings).toEqual([]);
  });

  it('treats published: false as a draft and warns about missing fields', () => {
    const parsed = parseArticleFile('draft-one', article({ published: 'false' }, 'x'), {
      username: 'alice',
    });
    expect(parsed.published).toBe(false);
    expect(parsed.originalUrl).toBeNull();
    expect(parsed.title).toBe('draft-one');
    expect(parsed.warnings.map((w) => w.code)).toContain('title-missing');
    const none = parseArticleFile('no-fm', '# hello', { username: null });
    expect(none.warnings.map((w) => w.code)).toContain('frontmatter-missing');
  });

  it('reads Zenn dates as Japan time unless they carry an offset', () => {
    expect(parseZennDate('2024-01-02')).toBe('2024-01-01T15:00:00.000Z');
    expect(parseZennDate('2020-09-06T21:51:55.511+09:00')).toBe('2020-09-06T12:51:55.511Z');
    expect(parseZennDate('soon')).toBeNull();
  });
});

describe('zip safety', () => {
  const limits = { maxBytes: 1024 * 1024, maxFiles: 50, maxUncompressedBytes: 1024 * 1024 };

  it('rejects entries that could escape the archive', () => {
    for (const name of [
      '../evil.md',
      'a/../../evil',
      '/etc/passwd',
      'C:/x',
      'a\\b',
      'a//b',
      'a/./b',
    ]) {
      expect(() => entryPath(name), name).toThrow(/unsafe path/);
    }
    expect(entryPath('repo-main/articles/a.md')).toBe('repo-main/articles/a.md');
    expect(entryPath('repo-main/')).toBeNull();
    const evil = zipSync({ 'articles/../../evil.md': enc.encode('x') });
    expect(() => readArchive(evil, limits, () => true)).toThrow(/unsafe path/);
  });

  it('strips a single top-level directory (GitHub archives) and extracts only wanted files', () => {
    const zip = zipSync({
      'repo-main/articles/a.md': enc.encode('a'),
      'repo-main/README.md': enc.encode('readme'),
      'repo-main/images/x.png': PNG,
    });
    const files = readArchive(
      zip,
      limits,
      (p) => p.startsWith('articles/') || p.startsWith('images/'),
    );
    expect([...files.keys()].toSorted()).toEqual(['articles/a.md', 'images/x.png']);
  });

  it('enforces size and file count limits', () => {
    const many = zipSync(
      Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.md`, enc.encode('x')])),
    );
    expect(() => readArchive(many, limits, () => true)).toThrow(/more than 50 files/);
    const big = zipSync({ 'articles/big.md': new Uint8Array(2 * 1024 * 1024) });
    expect(() =>
      readArchive(big, { ...limits, maxUncompressedBytes: 1024 * 1024 }, () => true),
    ).toThrow(/exceed/);
    expect(() => readArchive(new Uint8Array(limits.maxBytes + 1), limits, () => true)).toThrow(
      /larger/,
    );
    expect(() => readArchive(enc.encode('not a zip'), limits, () => true)).toThrow(/zip/);
  });
});

describe('HTML to Zenn Markdown', () => {
  const convert = (html: string) => zennHtmlToMarkdown(html);

  it('restores messages, accordions and nesting', () => {
    const { markdown } = convert(
      '<aside class="msg message"><span class="msg-symbol">!</span><div class="msg-content"><p>注意</p></div></aside>' +
        '<aside class="msg alert"><span class="msg-symbol">!</span><div class="msg-content"><p>警告</p></div></aside>' +
        '<details><summary>タイトル</summary><div class="details-content"><aside class="msg message"><div class="msg-content"><p>中身</p></div></aside></div></details>',
    );
    expect(markdown).toContain(':::message\n注意\n:::');
    expect(markdown).toContain(':::message alert\n警告\n:::');
    expect(markdown).toContain('::::details タイトル\n:::message\n中身\n:::\n::::');
  });

  it('restores code blocks with file names and diffs', () => {
    const { markdown, warnings } = convert(
      '<div class="code-block-container"><div class="code-block-filename-container"><span class="code-block-filename">foo.ts</span></div><pre class="shiki"><code><span class="line"><span>const a = 1;</span></span>\n<span class="line"></span></code></pre></div>' +
        '<div class="code-block-container"><pre class="shiki"><code><span class="line diff add"><span class="diff-prefix">+</span><span>x</span></span>\n<span class="line diff remove"><span class="diff-prefix">-</span><span>y</span></span>\n<span class="line"></span></code></pre></div>' +
        '<pre><code class="language-python">print("```")</code></pre>' +
        '<div class="code-block-container"><pre class="shiki"><code><span class="line">plain</span></code></pre></div>',
    );
    expect(markdown).toContain('```\nplain\n```');
    expect(markdown).toContain('```ts:foo.ts\nconst a = 1;\n```');
    expect(markdown).toContain('```diff\n+x\n-y\n```');
    expect(markdown).toContain('````python\nprint("```")\n````');
    expect(warnings.map((w) => w.code)).toContain('code-language');
  });

  it('restores KaTeX, footnotes and image widths', () => {
    const { markdown } = convert(
      '<section class="zenn-katex"><eqn><embed-katex display-mode="1">e^{i\\theta}</embed-katex></eqn></section>' +
        '<p>式<embed-katex><eq class="zenn-katex">a\\ne0</eq></embed-katex>と$5</p>' +
        '<p>脚注<sup class="footnote-ref"><a href="#fn-a1-1" id="fnref-a1-1">[1]</a></sup></p>' +
        '<p><img src="https://static.zenn.studio/user-upload/abc" alt="図" width="250" class="md-img"><br>\n<em>キャプション</em></p>' +
        '<section class="footnotes"><span class="footnotes-title">脚注</span><ol class="footnotes-list"><li id="fn-a1-1" class="footnote-item"><p>内容 <a href="#fnref-a1-1" class="footnote-backref">↩︎</a></p></li></ol></section>',
    );
    expect(markdown).toContain('$$\ne^{i\\theta}\n$$');
    expect(markdown).toContain('式$a\\ne0$と\\$5');
    expect(markdown).toContain('脚注[^1]');
    expect(markdown).toContain('[^1]: 内容');
    expect(markdown).not.toContain('↩');
    expect(markdown).toContain(
      '![図](https://static.zenn.studio/user-upload/abc =250x)  \n*キャプション*',
    );
  });

  it('turns embeds into Zenn embed syntax or plain links, never raw HTML', () => {
    const { markdown, warnings } = convert(
      '<p><span class="embed-block zenn-embedded zenn-embedded-card"><iframe src="https://embed.zenn.studio/card#x" data-content="https%3A%2F%2Fexample.com%2Fa"></iframe></span><a href="https://example.com/a" style="display:none">https://example.com/a</a></p>' +
        '<span class="embed-block zenn-embedded zenn-embedded-github"><iframe data-content="https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fblob%2Fmain%2FREADME"></iframe></span>' +
        '<span class="embed-block zenn-embedded zenn-embedded-mermaid"><iframe data-content="graph%20TB%0AA--%3EB"></iframe></span>' +
        '<span class="embed-block zenn-embedded zenn-embedded-html"><iframe data-content="%3Cscript%3Ealert(1)%3C%2Fscript%3E"></iframe></span>' +
        '<span class="embed-block embed-youtube"><iframe src="https://www.youtube-nocookie.com/embed/WRVsOCh907o"></iframe></span>' +
        '<iframe src="https://speakerdeck.com/player/abc"></iframe>' +
        '<script>alert(1)</script><p onclick="x()">本文 &lt;b&gt; <a href="javascript:alert(1)">危険</a> <a href="/zenn/articles/x">相対</a></p>',
    );
    expect(markdown).toContain('@[card](https://example.com/a)');
    expect(markdown).not.toContain('display:none');
    expect(markdown).toContain('@[github](https://github.com/o/r/blob/main/README)');
    expect(markdown).toContain('```mermaid\ngraph TB\nA-->B\n```');
    expect(markdown).toContain('@[youtube](WRVsOCh907o)');
    expect(markdown).toContain('<https://speakerdeck.com/player/abc>');
    expect(markdown).not.toMatch(/<script|<iframe|onclick|alert\(1\)|javascript:/);
    expect(markdown).toContain('本文 \\<b\\> 危険 [相対](https://zenn.dev/zenn/articles/x)');
    expect(warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['embed-html', 'embed-link', 'link-dropped']),
    );
  });

  it('keeps tables, lists and headings readable', () => {
    const { markdown } = convert(
      '<h2 id="x"><a class="header-anchor-link" href="#x" aria-hidden="true"></a> 見出し</h2>' +
        '<ul><li>a<ul><li>b</li></ul></li><li><input type="checkbox" checked> done</li></ul><ol start="3"><li>three</li><li>four</li></ol>' +
        '<table><thead><tr><th>A</th><th style="text-align:right">B</th></tr></thead><tbody><tr><td>1|2</td><td><s>x</s></td></tr></tbody></table>',
    );
    expect(markdown).toContain('## 見出し');
    expect(markdown).toContain('- a\n  - b\n- [x] done');
    expect(markdown).toContain('3. three\n4. four');
    expect(markdown).toContain('| A | B |\n| --- | ---: |\n| 1\\|2 | ~~x~~ |');
  });
});

describe('image references', () => {
  it('classifies local, Zenn CDN and external images outside code', () => {
    const md = [
      '![a](/images/a.png)',
      '![b](../images/sub/b.png =250x)',
      '![c](https://static.zenn.studio/user-upload/c)',
      '![d](https://storage.googleapis.com/zenn-user-upload/d.png)',
      '![e](https://example.com/e.png)',
      '`![f](/images/f.png)`',
      '```',
      '![g](/images/g.png)',
      '```',
    ].join('\n');
    expect(findImages(md).map((r) => [r.url, r.kind, r.path])).toEqual([
      ['/images/a.png', 'local', 'images/a.png'],
      ['../images/sub/b.png', 'local', 'images/sub/b.png'],
      ['https://static.zenn.studio/user-upload/c', 'zenn', undefined],
      ['https://storage.googleapis.com/zenn-user-upload/d.png', 'zenn', undefined],
      ['https://example.com/e.png', 'external', undefined],
    ]);
    expect(localImagePath('../../etc/passwd')).toBeNull();
    expect(localImagePath('/articles/x.png')).toBeNull();
  });

  it('rewrites only the URL and leaves code alone', () => {
    const md = '![a](/images/a.png =250x)\n`![a](/images/a.png)`\n```\n![a](/images/a.png)\n```';
    expect(rewriteImages(md, new Map([['/images/a.png', '/media/blogs/b/1.png']]))).toBe(
      '![a](/media/blogs/b/1.png =250x)\n`![a](/images/a.png)`\n```\n![a](/images/a.png)\n```',
    );
  });
});

describe('slugs', () => {
  it('adapts Zenn slugs and plans around collisions', () => {
    expect(normalizeSlug('_my_Slug-')).toBe('my_slug');
    expect(normalizeSlug('---')).toBeNull();
    const plans = planSlugs(
      ['taken-one', 'fresh-one', 'fresh-one', 'about', '___'],
      new Set(['taken-one', 'taken-one-zenn']),
    );
    expect(plans.map((p) => [p.conflict, p.suggestion])).toEqual([
      ['exists', 'taken-one-zenn-2'],
      ['none', 'fresh-one'],
      ['duplicate', 'fresh-one-zenn'],
      ['reserved', 'about-zenn'],
      ['invalid', expect.stringMatching(/^[0-9a-f]{14}$/)],
    ]);
  });
});

describe('outgoing requests (SSRF)', () => {
  it('only allows GitHub archives, the Zenn API and Zenn image CDNs', () => {
    for (const ok of [
      'https://github.com/o/r/archive/HEAD.zip',
      'https://codeload.github.com/o/r/zip/refs/heads/main',
      'https://zenn.dev/api/articles?username=a',
      'https://zenn.dev/api/articles/abc',
      'https://static.zenn.studio/user-upload/x',
      'https://storage.googleapis.com/zenn-user-upload/x.png',
    ]) {
      expect(checkAllowedUrl(ok).href).toBe(new URL(ok).href);
    }
    for (const bad of [
      'http://zenn.dev/api/articles',
      'https://zenn.dev/alice',
      'https://zenn.dev:8443/api/articles',
      'https://user:pw@github.com/o/r/archive/HEAD.zip',
      'https://github.com/o/r',
      'https://storage.googleapis.com/other-bucket/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/api/articles',
      'file:///etc/passwd',
    ]) {
      expect(() => checkAllowedUrl(bad), bad).toThrow();
    }
  });

  it('re-checks redirects, the public address check and the size limit', async () => {
    const fetcher = new SafeFetcher({
      fetch: async (request) =>
        request.url.includes('archive')
          ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/x' } })
          : new Response('x'.repeat(100)),
      validate: async () => {},
    });
    await expect(
      fetcher.get('https://github.com/o/r/archive/HEAD.zip', { maxBytes: 10 }),
    ).rejects.toThrow(/https/);
    await expect(
      fetcher.get('https://zenn.dev/api/articles/abc', { maxBytes: 10 }),
    ).rejects.toThrow(/larger/);
    const privateDns = new SafeFetcher({
      fetch: async () => new Response('ok'),
      validate: async () => {
        throw new Error('private');
      },
    });
    await expect(
      privateDns.get('https://zenn.dev/api/articles/abc', { maxBytes: 10 }),
    ).rejects.toMatchObject({ details: { reason: 'url_not_public' } });
  });

  it('parses GitHub repository URLs', () => {
    expect(parseGithubUrl('https://github.com/alice/zenn-content')).toMatchObject({
      archiveUrl: 'https://github.com/alice/zenn-content/archive/HEAD.zip',
    });
    expect(parseGithubUrl('https://github.com/alice/zenn-content/tree/feat/x').archiveUrl).toBe(
      'https://codeload.github.com/alice/zenn-content/zip/refs/heads/feat/x',
    );
    expect(parseGithubUrl('https://github.com/alice/zenn.git', 'dev').branch).toBe('dev');
    for (const bad of [
      'https://gitlab.com/a/b',
      'https://github.com/a',
      'http://github.com/a/b',
      'https://github.com/a/b/blob/main/x.md',
    ]) {
      expect(() => parseGithubUrl(bad), bad).toThrow();
    }
    expect(() => parseGithubUrl('https://github.com/a/b', '../x')).toThrow();
  });
});

// ---- the plugin on the server ----

let h: Harness;
let runtime: PluginRuntime;
let alice: Principal;
let blogId: string;
let requests: string[];
let zennApi: Map<string, unknown>;
let request: (path: string, init?: RequestInit & { user?: string }) => Promise<Response>;

const API = '/api/plugins/zenn-import';

function mockFetch(req: Request): Promise<Response> {
  requests.push(req.url);
  const url = new URL(req.url);
  if (url.hostname === 'zenn.dev') {
    const key = `${url.pathname}${url.search}`;
    const body = zennApi.get(key);
    return Promise.resolve(
      body === undefined ? new Response('{}', { status: 404 }) : Response.json(body),
    );
  }
  if (url.hostname === 'static.zenn.studio') return Promise.resolve(new Response(PNG));
  if (url.hostname === 'github.com') {
    return Promise.resolve(
      new Response(null, {
        status: 302,
        headers: { location: 'https://codeload.github.com/alice/zenn/zip/refs/heads/main' },
      }),
    );
  }
  if (url.hostname === 'codeload.github.com') return Promise.resolve(new Response(repoZip()));
  return Promise.resolve(new Response('unexpected', { status: 500 }));
}

function repoZip(): Uint8Array {
  return zipSync({
    'zenn-main/articles/published-one.md': enc.encode(
      article(
        {
          title: '"公開済みの記事"',
          emoji: '"🦊"',
          type: '"idea"',
          topics: '["zenn"]',
          published: 'true',
          published_at: '2023-05-01 10:00',
        },
        '\n![図](/images/a.png =250x)\n\n![外部](https://static.zenn.studio/user-upload/zz)\n\n![無い](/images/missing.png)\n',
      ),
    ),
    'zenn-main/articles/draft-one.md': enc.encode(
      article({ title: '"下書き"', published: 'false' }, '下書きの本文'),
    ),
    'zenn-main/articles/taken-slug.md': enc.encode(
      article({ title: '"衝突"', published: 'true' }, '衝突'),
    ),
    'zenn-main/books/my-book/config.yaml': enc.encode('title: "私の本"\n'),
    'zenn-main/images/a.png': PNG,
    'zenn-main/README.md': enc.encode('readme'),
  });
}

async function drain(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const index = h.jobs.sent.findIndex((s) => s.message.type === 'plugin.job');
    if (index === -1) return;
    const [{ message }] = h.jobs.sent.splice(index, 1) as [{ message: JobMessage }];
    if (message.type === 'plugin.job') await runtime.runJob(message);
  }
}

async function publishQueued(): Promise<void> {
  for (const { message } of h.jobs.sent.splice(0)) {
    if (message.type === 'post.publish') await h.services.posts.executePublish(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

beforeEach(async () => {
  h = createHarness();
  alice = h.addUser('alice');
  h.addUser('bob');
  requests = [];
  zennApi = new Map();
  const plugin = createZennImportPlugin({ fetch: mockFetch, validateUrl: async () => {} });
  runtime = attachPlugins(h.services, {
    plugins: [plugin],
    db: sqlitePluginDatabase(h.database.sqlite),
  });
  await runtime.ready();
  blogId = (
    await h.services.blogs.createUserBlog(alice, {
      handle: 'alice',
      displayName: 'Alice',
      title: 'Blog',
    })
  ).blog.id;
  await h.services.posts.createDraft(alice, {
    blogId,
    slug: 'taken-slug',
    title: 'existing',
    bodyMd: 'x',
  });
  const app = createApp({
    plugins: [plugin],
    services: () => h.services,
    resolvePrincipal: async (c) => {
      const userId = c.req.header('x-test-user');
      const agent = c.req.header('x-test-agent');
      if (!userId) return null;
      return agent ? { via: 'agent', userId, agentClientId: agent } : sessionPrincipal(userId);
    },
  });
  request = (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (init.user) headers.set('x-test-user', init.user);
    if (typeof init.body === 'string') headers.set('content-type', 'application/json');
    return Promise.resolve(app.request(path, { ...init, headers }, {} as ServerEnv));
  };
});

afterEach(() => {
  h.database.close();
});

async function githubPreview(): Promise<JobView> {
  const res = await request(`${API}/previews`, {
    method: 'POST',
    user: 'alice',
    body: JSON.stringify({
      kind: 'github',
      blogId,
      url: 'https://github.com/alice/zenn',
      zennUsername: 'alice',
    }),
  });
  expect(res.status).toBe(201);
  return json<JobView>(res);
}

const item = (job: JobView, slug: string) => {
  const found = job.items.find((i) => i.slug === slug);
  if (!found) throw new Error(`no item ${slug}`);
  return found;
};

describe('zenn-import plugin', () => {
  it('previews a zenn-cli repository from GitHub with conflicts, books and image counts', async () => {
    const job = await githubPreview();
    expect(requests).toEqual([
      'https://github.com/alice/zenn/archive/HEAD.zip',
      'https://codeload.github.com/alice/zenn/zip/refs/heads/main',
    ]);
    expect(job.status).toBe('preview');
    expect(job.source).toEqual({ kind: 'github', label: 'github.com/alice/zenn' });
    expect(item(job, 'published-one')).toMatchObject({
      title: '公開済みの記事',
      published: true,
      publishedAt: '2023-05-01T01:00:00.000Z',
      topics: ['zenn'],
      imageCount: 3,
      originalUrl: 'https://zenn.dev/alice/articles/published-one',
      slugPlan: { conflict: 'none', slug: 'published-one' },
    });
    expect(item(job, 'taken-slug').slugPlan).toMatchObject({
      conflict: 'exists',
      suggestion: 'taken-slug-zenn',
    });
    expect(item(job, 'my-book')).toMatchObject({ kind: 'book', status: 'skipped' });
    expect(item(job, 'my-book').warnings[0]?.code).toBe('book-unsupported');
    // The archive is kept for the images until the import ran.
    expect([...h.blobs.objects.keys()]).toEqual([`plugins/zenn-import/${job.id}.zip`]);
  });

  it('imports drafts and posts awaiting approval, copies images and never overwrites', async () => {
    const job = await githubPreview();
    const pub = item(job, 'published-one');
    const draft = item(job, 'draft-one');
    const taken = item(job, 'taken-slug');

    const clash = await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: taken.index }] }),
    });
    expect(clash.status).toBe(409);
    expect((await json<{ details: { reason: string } }>(clash)).details.reason).toBe('slug_taken');

    const run = await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({
        items: [
          { index: pub.index },
          { index: draft.index },
          { index: taken.index, slug: 'taken-slug-zenn' },
        ],
      }),
    });
    expect(run.status).toBe(200);
    expect((await json<JobView>(run)).status).toBe('running');
    // One import at a time per user.
    const second = await request(`${API}/previews`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ kind: 'github', blogId, url: 'https://github.com/alice/zenn' }),
    });
    expect(second.status).toBe(409);

    await drain();
    const done = await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' }));
    expect(done.status).toBe('done');
    expect(done.processed).toBe(3);
    expect(h.blobs.objects.has(`plugins/zenn-import/${job.id}.zip`)).toBe(false);

    const imported = item(done, 'published-one');
    expect(imported).toMatchObject({ status: 'imported', postStatus: 'awaiting_approval' });
    expect(imported.warnings.map((w) => w.code)).toContain('image-failed');
    const { post, revision } = await h.services.posts.getPost(alice, imported.postId!, 'head');
    expect(post.slug).toBe('published-one');
    expect(revision.title).toBe('公開済みの記事');
    expect(revision.bodyMd).toMatch(/!\[図\]\(\/media\/blogs\/[^)]+\.png =250x\)/);
    expect(revision.bodyMd).toMatch(/!\[外部\]\(\/media\/blogs\/[^)]+\.png\)/);
    // A failed image keeps its original path.
    expect(revision.bodyMd).toContain('![無い](/images/missing.png)');
    expect(revision.frontmatterJson).toMatchObject({
      emoji: '🦊',
      type: 'idea',
      topics: ['zenn'],
      published_at: '2023-05-01T01:00:00.000Z',
      zenn: { slug: 'published-one', url: 'https://zenn.dev/alice/articles/published-one' },
    });
    const assets = await h.services.assets.listAssets(alice, blogId);
    expect(assets).toHaveLength(2);

    expect(item(done, 'draft-one')).toMatchObject({ status: 'imported', postStatus: 'draft' });
    expect(item(done, 'taken-slug')).toMatchObject({
      status: 'imported',
      targetSlug: 'taken-slug-zenn',
    });
    // The existing post is untouched.
    const existing = await h.services.context.repo.getPostBySlug(blogId, 'taken-slug');
    expect((await h.services.context.repo.getRevision(existing!.headRevisionId!))?.title).toBe(
      'existing',
    );

    const actions = h.database.sqlite
      .prepare("SELECT action FROM audit_log WHERE action LIKE 'zenn_import.%' ORDER BY created_at")
      .all() as Array<{ action: string }>;
    expect(actions.map((a) => a.action)).toEqual([
      'zenn_import.preview',
      'zenn_import.run',
      'zenn_import.done',
    ]);
  });

  it('approves in bulk without delivery by default, keeping the original date and Zenn as canonical', async () => {
    const job = await githubPreview();
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: item(job, 'published-one').index }] }),
    });
    await drain();
    const postId = item(
      await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' })),
      'published-one',
    ).postId!;

    const res = await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ postIds: [postId] }),
    });
    expect(res.status).toBe(200);
    expect((await json<{ results: unknown[] }>(res)).results).toEqual([{ postId, ok: true }]);
    await publishQueued();

    const post = await h.services.context.repo.getPost(postId);
    expect(post).toMatchObject({ status: 'published', federationState: 'withheld' });
    expect(post?.publishedAt?.toISOString()).toBe('2023-05-01T01:00:00.000Z');
    // Grace period over: a withheld post is never federated.
    h.clock.advanceMinutes(60);
    expect(await h.services.posts.executeFederate({ postId })).toMatchObject({
      status: 'skipped',
      reason: 'withheld',
    });

    const page = await h.services.public.getPost('alice', 'published-one');
    expect(page.canonicalUrl).toBe('https://zenn.dev/alice/articles/published-one');
    expect(page.emoji).toBe('🦊');
    expect(page.articleType).toBe('idea');
    expect(await h.services.public.blogFeed('http://x', 'alice', 'rss')).not.toContain(
      'published-one',
    );
  });

  it('keeps delivered imports whose canonical copy is on Zenn out of the sitemap', async () => {
    const job = await githubPreview();
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: item(job, 'published-one').index }] }),
    });
    await drain();
    const postId = item(
      await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' })),
      'published-one',
    ).postId!;
    await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ postIds: [postId], deliver: true }),
    });
    await publishQueued();
    h.clock.advanceMinutes(60);
    await h.services.posts.executeFederate({ postId });
    expect((await h.services.context.repo.getPost(postId))?.federationState).toBe('delivered');
    expect(await h.services.public.blogFeed('http://x', 'alice', 'rss')).toContain(
      '/@alice/published-one',
    );
    const xml = await h.services.sitemap.sitemap('http://x');
    expect(xml).not.toContain('published-one');
    expect(xml).toContain('<loc>http://x/@alice</loc>');
  });

  it('lists withheld imports in RSS when asked, and delivers them when chosen', async () => {
    const job = await githubPreview();
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({
        items: [
          { index: item(job, 'published-one').index },
          { index: item(job, 'taken-slug').index, slug: 'another' },
        ],
        canonical: 'self',
      }),
    });
    await drain();
    const done = await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' }));
    const listed = item(done, 'published-one').postId!;
    const delivered = item(done, 'taken-slug').postId!;
    await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ postIds: [listed], listInFeed: true }),
    });
    await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ postIds: [delivered], deliver: true }),
    });
    await publishQueued();
    expect((await h.services.context.repo.getPost(listed))?.federationState).toBe('withheld');
    expect((await h.services.context.repo.getPost(delivered))?.federationState).toBe('pending');
    const feed = await h.services.public.blogFeed('http://x', 'alice', 'rss');
    expect(feed).toContain('/@alice/published-one');
    expect(feed).not.toContain('/@alice/another');
    h.clock.advanceMinutes(60);
    await h.services.posts.executeFederate({ postId: delivered });
    expect(await h.services.public.blogFeed('http://x', 'alice', 'rss')).toContain(
      '/@alice/another',
    );
    // canonical: self
    expect((await h.services.public.getPost('alice', 'published-one')).canonicalUrl).toBeNull();
  });

  it('lets only people in a web session approve, and only their own imports', async () => {
    const job = await githubPreview();
    const agentRes = await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      headers: { 'x-test-agent': 'bot' },
      user: 'alice',
      body: JSON.stringify({ postIds: ['x'] }),
    });
    expect(agentRes.status).toBe(403);
    const other = await request(`${API}/jobs/${job.id}`, { user: 'bob' });
    expect(other.status).toBe(404);
    const blogOfOther = await request(`${API}/previews`, {
      method: 'POST',
      user: 'bob',
      body: JSON.stringify({ kind: 'github', blogId, url: 'https://github.com/alice/zenn' }),
    });
    expect(blogOfOther.status).toBe(403);
  });

  it('accepts zip uploads and single Markdown files', async () => {
    const form = new FormData();
    form.set('blogId', blogId);
    form.set('file', new File([repoZip()], 'zenn.zip', { type: 'application/zip' }));
    const zip = await request(`${API}/previews`, { method: 'POST', user: 'alice', body: form });
    expect(zip.status).toBe(201);
    const zipJob = await json<JobView>(zip);
    expect(zipJob.items.filter((i) => i.kind === 'article')).toHaveLength(3);
    expect(zipJob.warnings.map((w) => w.code)).toContain('canonical-unknown');

    const md = new FormData();
    md.set('blogId', blogId);
    md.set(
      'file',
      new File(
        [article({ title: '"単体"', published: 'true' }, '![x](/images/x.png)')],
        'single-post.md',
      ),
    );
    const single = await json<JobView>(
      await request(`${API}/previews`, { method: 'POST', user: 'alice', body: md }),
    );
    expect(single.items).toHaveLength(1);
    expect(single.items[0]).toMatchObject({ slug: 'single-post', title: '単体' });
    expect(single.items[0]?.warnings.map((w) => w.code)).toContain('image-local-missing');
    // The newer preview replaced the older one.
    expect((await request(`${API}/jobs/${zipJob.id}`, { user: 'alice' })).status).toBe(404);

    const unsafe = new FormData();
    unsafe.set('blogId', blogId);
    unsafe.set('file', new File([zipSync({ '../articles/x.md': enc.encode('x') })], 'evil.zip'));
    const refused = await request(`${API}/previews`, {
      method: 'POST',
      user: 'alice',
      body: unsafe,
    });
    expect(refused.status).toBe(400);
  });

  it('imports by Zenn username only with consent, fetching bodies in the background', async () => {
    zennApi.set('/api/articles?username=alice&order=latest&page=1', {
      articles: [
        {
          slug: 'zenn-one',
          title: 'Zenn の記事',
          emoji: '📝',
          article_type: 'tech',
          published_at: '2022-02-02T10:00:00.000+09:00',
          path: '/alice/articles/zenn-one',
        },
      ],
      next_page: 2,
    });
    zennApi.set('/api/articles?username=alice&order=latest&page=2', {
      articles: [
        {
          slug: 'zenn-two',
          title: '二つ目',
          emoji: '🐱',
          article_type: 'idea',
          published_at: '2021-01-01T00:00:00.000+09:00',
          path: '/alice/articles/zenn-two',
        },
      ],
      next_page: null,
    });
    zennApi.set('/api/articles/zenn-one', {
      article: {
        title: 'Zenn の記事',
        topics: [{ name: 'zenn' }, { name: 'markdown' }],
        body_html:
          '<aside class="msg message"><div class="msg-content"><p>こんにちは</p></div></aside><p><img src="https://static.zenn.studio/user-upload/img1" alt=""></p>',
      },
    });

    const noConsent = await request(`${API}/previews`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ kind: 'zenn', blogId, username: 'alice', confirmOwnArticles: false }),
    });
    expect(noConsent.status).toBe(400);
    expect(requests).toEqual([]);

    const res = await request(`${API}/previews`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ kind: 'zenn', blogId, username: 'alice', confirmOwnArticles: true }),
    });
    expect(res.status).toBe(201);
    const fetching = await json<JobView>(res);
    expect(fetching.status).toBe('fetching');
    await drain();
    const job = await json<JobView>(await request(`${API}/jobs/${fetching.id}`, { user: 'alice' }));
    expect(job.status).toBe('preview');
    expect(item(job, 'zenn-one')).toMatchObject({
      status: 'ready',
      topics: ['zenn', 'markdown'],
      imageCount: 1,
      originalUrl: 'https://zenn.dev/alice/articles/zenn-one',
      publishedAt: '2022-02-02T01:00:00.000Z',
    });
    // The second article's detail is missing (404): it is marked failed, the rest goes on.
    expect(item(job, 'zenn-two')).toMatchObject({ status: 'failed' });

    const audit = h.database.sqlite
      .prepare("SELECT metadata FROM audit_log WHERE action = 'zenn_import.preview'")
      .get() as { metadata: string };
    expect(JSON.parse(audit.metadata)).toMatchObject({
      confirmedOwnArticles: true,
      zennUsername: 'alice',
    });

    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: item(job, 'zenn-one').index }] }),
    });
    await drain();
    const done = await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' }));
    const { revision } = await h.services.posts.getPost(
      alice,
      item(done, 'zenn-one').postId!,
      'head',
    );
    expect(revision.bodyMd).toMatch(/^:::message\nこんにちは\n:::\n\n!\[\]\(\/media\/blogs\//);
  });

  it('explains Zenn API failures and points to the GitHub import', async () => {
    const res = await request(`${API}/previews`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ kind: 'zenn', blogId, username: 'nobody', confirmOwnArticles: true }),
    });
    expect(res.status).toBe(400);
    const body = await json<{ details: { reason: string; hint: string } }>(res);
    expect(body.details.reason).toBe('zenn_not_found');
    expect(body.details.hint).toContain('GitHub');
  });
});

describe('zenn-import security', () => {
  it('runs as whoever started the run, and agents only see their own imports', async () => {
    const tool = h.services.agentTools.get('import_zenn')!;
    const agentCtx = (clientId: string): AgentToolContext => ({
      principal: { via: 'agent', userId: 'alice', agentClientId: clientId },
      grant: {
        userId: 'alice',
        clientId,
        blogIds: [blogId],
        scopes: ['drafts:write', 'assets:write'],
      },
      services: h.services,
      origin: 'http://localhost',
      assertBlog: () => {},
      checkQuota: (kind, blog, amount) =>
        h.services.agentQuotas.check(agentPrincipal('alice', clientId), kind, blog, amount),
    });
    // A preview from the web UI is invisible to an agent of the same user.
    const web = await githubPreview();
    await expect(
      tool.handler({ blog_id: blogId, action: 'status', job_id: web.id }, agentCtx('bot')),
    ).rejects.toMatchObject({ code: 'not_found' });
    const preview = (await tool.handler(
      {
        blog_id: blogId,
        action: 'preview',
        source: { type: 'github', url: 'https://github.com/alice/zenn', zenn_username: 'alice' },
      },
      agentCtx('bot'),
    )) as { job_id: string; articles: Array<{ index: number; slug: string }> };
    const index = preview.articles.find((a) => a.slug === 'draft-one')!.index;
    // Another agent client cannot see or run it.
    await expect(
      tool.handler(
        { blog_id: blogId, action: 'run', job_id: preview.job_id, items: [{ index }] },
        agentCtx('other-bot'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    // The person runs the agent's preview from the web UI: the run is theirs, not the agent's.
    const res = await request(`${API}/jobs/${preview.job_id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index }] }),
    });
    expect(res.status).toBe(200);
    await drain();
    const done = await json<JobView>(
      await request(`${API}/jobs/${preview.job_id}`, { user: 'alice' }),
    );
    const { revision } = await h.services.posts.getPost(
      alice,
      item(done, 'draft-one').postId!,
      'head',
    );
    expect(revision.authorKind).toBe('human');
  });

  it('leaves delivery settings alone when approval fails', async () => {
    const job = await githubPreview();
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: item(job, 'published-one').index }] }),
    });
    await drain();
    const postId = item(
      await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' })),
      'published-one',
    ).postId!;
    const runtimeStore = h.database.sqlite;
    const deliveryOf = () =>
      runtimeStore
        .prepare('SELECT deliver, list_in_feed FROM zenn_import_posts WHERE post_id = ?')
        .get(postId) as { deliver: number; list_in_feed: number };
    expect(deliveryOf()).toEqual({ deliver: 0, list_in_feed: 0 });
    // The approval is refused (the head revision changes between listing and approving).
    const original = h.services.posts.approve.bind(h.services.posts);
    h.services.posts.approve = async () => {
      throw new Error('approval refused');
    };
    try {
      const res = await request(`${API}/jobs/${job.id}/approve`, {
        method: 'POST',
        user: 'alice',
        body: JSON.stringify({ postIds: [postId], deliver: true }),
      });
      expect((await json<{ results: Array<{ ok: boolean }> }>(res)).results[0]?.ok).toBe(false);
    } finally {
      h.services.posts.approve = original;
    }
    expect(deliveryOf()).toEqual({ deliver: 0, list_in_feed: 0 });
  });

  it('refuses bulk approval without the approve capability before changing anything', async () => {
    const job = await githubPreview();
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: item(job, 'published-one').index }] }),
    });
    await drain();
    const postId = item(
      await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' })),
      'published-one',
    ).postId!;
    // The import is handed to bob, who has no role on alice's blog (no approve capability).
    h.database.sqlite.prepare("UPDATE zenn_import_jobs SET user_id = 'bob'").run();
    const res = await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'bob',
      body: JSON.stringify({ postIds: [postId], deliver: true }),
    });
    expect(res.status).toBe(403);
    const row = h.database.sqlite
      .prepare('SELECT deliver FROM zenn_import_posts WHERE post_id = ?')
      .get(postId) as { deliver: number };
    expect(row.deliver).toBe(0);
  });

  it('clamps a future original publish date to now', async () => {
    const md = new FormData();
    md.set('blogId', blogId);
    md.set('zennUsername', 'alice');
    md.set(
      'file',
      new File(
        [article({ title: '"未来"', published: 'true', published_at: '2030-01-01 00:00' }, 'x')],
        'future-post.md',
      ),
    );
    const job = await json<JobView>(
      await request(`${API}/previews`, { method: 'POST', user: 'alice', body: md }),
    );
    expect(job.items[0]?.warnings.map((w) => w.code)).toContain('published-at-future');
    await request(`${API}/jobs/${job.id}/run`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ items: [{ index: 0 }] }),
    });
    await drain();
    const postId = item(
      await json<JobView>(await request(`${API}/jobs/${job.id}`, { user: 'alice' })),
      'future-post',
    ).postId!;
    const { revision } = await h.services.posts.getPost(alice, postId, 'head');
    expect(revision.frontmatterJson).toMatchObject({ published_at: h.clock.now().toISOString() });
    await request(`${API}/jobs/${job.id}/approve`, {
      method: 'POST',
      user: 'alice',
      body: JSON.stringify({ postIds: [postId] }),
    });
    await publishQueued();
    const post = await h.services.context.repo.getPost(postId);
    expect(post?.publishedAt?.getTime()).toBeLessThanOrEqual(h.clock.now().getTime());
  });
});

describe('import_zenn MCP tool', () => {
  const ctxFor = (scopes: string[]): AgentToolContext => ({
    principal: { via: 'agent', userId: 'alice', agentClientId: 'bot' },
    grant: { userId: 'alice', clientId: 'bot', blogIds: [blogId], scopes: scopes as never },
    services: h.services,
    origin: 'http://localhost',
    assertBlog: (id) => {
      if (id !== blogId) throw new Error('blog not granted');
    },
    checkQuota: (kind, blog, amount) =>
      h.services.agentQuotas.check(agentPrincipal('alice', 'bot'), kind, blog, amount),
  });

  it('needs drafts:write and assets:write, and stops at drafts awaiting approval', async () => {
    const tool = h.services.agentTools.get('import_zenn');
    expect(tool?.requiredScope).toBe('drafts:write');
    const input = {
      blog_id: blogId,
      action: 'preview',
      source: { type: 'github', url: 'https://github.com/alice/zenn', zenn_username: 'alice' },
    };
    await expect(tool!.handler(input, ctxFor(['drafts:write']))).rejects.toMatchObject({
      details: { reason: 'insufficient_scope' },
    });
    const preview = (await tool!.handler(input, ctxFor(['drafts:write', 'assets:write']))) as {
      job_id: string;
      articles: Array<{ index: number; slug: string; slug_conflict?: string }>;
    };
    expect(preview.articles.find((a) => a.slug === 'taken-slug')?.slug_conflict).toBe('exists');
    const index = preview.articles.find((a) => a.slug === 'published-one')!.index;
    const run = (await tool!.handler(
      { blog_id: blogId, action: 'run', job_id: preview.job_id, items: [{ index }] },
      ctxFor(['drafts:write', 'assets:write']),
    )) as { status: string };
    expect(run.status).toBe('running');
    await drain();
    const status = (await tool!.handler(
      { blog_id: blogId, action: 'status', job_id: preview.job_id },
      ctxFor(['drafts:write', 'assets:write']),
    )) as { articles: Array<{ slug: string; post_status?: string; post_id?: string }> };
    const imported = status.articles.find((a) => a.slug === 'published-one');
    expect(imported?.post_status).toBe('awaiting_approval');
    // Revisions written by the import are the agent's.
    const { revision } = await h.services.posts.getPost(alice, imported!.post_id!, 'head');
    expect(revision.authorKind).toBe('agent');
    // Approval is not offered to agents.
    expect(h.services.agentTools.list().map((t) => t.name)).not.toContain('approve_import');
  });
});
