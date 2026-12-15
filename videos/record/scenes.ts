import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import type { ApiClient } from './lib/api.ts';
import type { Human } from './lib/human.ts';
import {
  authorizeHeadless,
  beginAuthorization,
  callTool,
  captureCode,
  connectMcp,
  exchangeCode,
} from './lib/mcp.ts';
import { PEER_ORG, PEER_PORT, peerLogin, type PeerSeed } from './peer.ts';
import { NEWCOMER, PASSWORD, USERS, type DemoUser, type SeedResult } from './seed.ts';

export interface SceneContext {
  page: Page;
  human: Human;
  origin: string;
  seed: SeedResult;
  stateDir: string;
  repoRoot: string;
  /** Records "label at N seconds into the video" in recordings/<video>/<scene>.marks.json. */
  mark: (label: string) => void;
  /** Saves the current on-screen box of the elements (their union) as <name> in <scene>.boxes.json. */
  box: (name: string, ...locators: Locator[]) => Promise<void>;
  as: (key: DemoUser['key']) => Promise<ApiClient>;
  /** The second instance (port 3001), started and seeded on first use. */
  peer: () => Promise<PeerSeed>;
  /** Replaces the browser's cookies with this client's session (cookies do not tell ports apart). */
  switchTo: (api: ApiClient) => Promise<void>;
  log: (line: string) => void;
}

export interface Scene {
  video: 'usage' | 'setup';
  name: string;
  /** Logged-in user for the browser, or null for a signed-out browser. */
  user: DemoUser['key'] | null;
  /** "todo": the app does not support this yet; the scene is skipped unless named explicitly. */
  status: 'ready' | 'todo';
  /** Runs before seeding, on an empty instance. */
  beforeSeed?: boolean;
  run: (ctx: SceneContext) => Promise<void>;
}

const tokenFile = (ctx: SceneContext) => join(ctx.stateDir, 'mcp-token.json');

async function mcpToken(ctx: SceneContext): Promise<string> {
  if (existsSync(tokenFile(ctx))) {
    return (JSON.parse(readFileSync(tokenFile(ctx), 'utf8')) as { token: string }).token;
  }
  const token = await authorizeHeadless(await ctx.as('sora'), 'Claude Code', ctx.seed.blogs.sora);
  writeFileSync(tokenFile(ctx), JSON.stringify({ token }));
  return token;
}

const settle = (page: Page) => page.waitForLoadState('networkidle').catch(() => undefined);

async function open(ctx: SceneContext, path: string, origin = ctx.origin): Promise<void> {
  await ctx.page.goto(new URL(path, origin).toString());
  await settle(ctx.page);
  await ctx.human.pause(800);
}

/**
 * window.confirm is a native dialog, which the page video does not capture. Draws a look-alike
 * (Chrome's layout, the app's real message) for the camera; the real confirm is accepted after.
 */
async function showConfirm(ctx: SceneContext, message: string): Promise<Locator> {
  const host = new URL(ctx.origin).host;
  await ctx.page.evaluate(
    ({ message, host }) => {
      const wrap = document.createElement('div');
      wrap.id = 'demo-confirm';
      wrap.style.cssText =
        'position:fixed;inset:0;z-index:2147483646;display:flex;justify-content:center;align-items:flex-start;padding-top:16px;background:rgba(0,0,0,0.04)';
      const box = document.createElement('div');
      box.id = 'demo-confirm-box';
      box.style.cssText =
        'width:448px;background:#fff;color:#1f1f1f;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,0.28);padding:22px 24px 18px;font:14px/1.6 system-ui,sans-serif';
      const title = document.createElement('div');
      title.textContent = host + ' の内容';
      title.style.cssText = 'font-size:15px;font-weight:600;margin-bottom:10px';
      const body = document.createElement('div');
      body.textContent = message;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:20px';
      for (const [label, primary] of [
        ['キャンセル', false],
        ['OK', true],
      ] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.dataset.demoConfirm = label;
        b.style.cssText = primary
          ? 'min-width:72px;padding:7px 16px;border-radius:18px;border:0;background:#0b57d0;color:#fff;font:inherit'
          : 'min-width:72px;padding:7px 16px;border-radius:18px;border:1px solid #c4c7c5;background:#fff;color:#0b57d0;font:inherit';
        row.append(b);
      }
      box.append(title, body, row);
      wrap.append(box);
      document.body.append(wrap);
    },
    { message, host },
  );
  return ctx.page.locator('[data-demo-confirm="OK"]');
}

const PEER_ORG_ADDRESS = `@${PEER_ORG}@localhost:${PEER_PORT}`;

async function until<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  ms = 60_000,
): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await probe().catch(() => undefined);
    if (found !== undefined) return found;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A dashboard panel (section.dash-panel) by its heading. */
const panel = (page: Page, heading: string | RegExp) =>
  page.locator('section.dash-panel').filter({ has: page.getByRole('heading', { name: heading }) });

export const SCENES: Scene[] = [
  {
    video: 'setup',
    name: 'first-admin',
    user: null,
    status: 'ready',
    beforeSeed: true,
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/signup');
      ctx.mark('signup-form');
      await human.type(page.getByLabel('表示名'), USERS.admin.name);
      await human.type(page.getByLabel('メールアドレス'), USERS.admin.email);
      await human.type(page.getByLabel('パスワード'), PASSWORD, { cps: 14 });
      await human.click(page.getByRole('button', { name: '登録する' }));
      await page.waitForURL((u) => !u.pathname.startsWith('/signup'), { timeout: 20_000 });
      await settle(page);
      ctx.mark('signed-up');
      await human.pause(1500);
      await open(ctx, '/admin/site');
      ctx.mark('admin-site');
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'signup',
    user: null,
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/signup?invite=${encodeURIComponent(ctx.seed.inviteToken)}`);
      ctx.mark('invite-form');
      await human.type(page.getByLabel('表示名'), NEWCOMER.name);
      const email = page.getByLabel('メールアドレス');
      if (!(await email.inputValue())) await human.type(email, NEWCOMER.email);
      else await human.hover(email, 700);
      await human.type(page.getByLabel('パスワード'), PASSWORD, { cps: 14 });
      await human.click(page.getByRole('button', { name: '登録する' }));
      await page.waitForURL((u) => !u.pathname.startsWith('/signup'), { timeout: 20_000 });
      await settle(page);
      ctx.mark('signed-up');
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'dashboard',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/dashboard');
      ctx.mark('dashboard');
      await human.hover(page.locator('a.dash-panel').filter({ hasText: 'そらの技術メモ' }), 1500);
      await human.hover(
        page.locator('a.dash-panel').filter({ hasText: 'mAIblog 開発ブログ' }),
        1500,
      );
      await human.hover(page.getByRole('heading', { name: 'Org を作成' }), 1500);
    },
  },
  {
    video: 'usage',
    name: 'create-blog',
    user: 'riku',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/dashboard');
      const form = page
        .locator('section.dash-panel')
        .filter({ hasText: '自分のブログを作成' })
        .locator('form');
      ctx.mark('form');
      await human.type(form.locator('input[name="handle"]'), 'riku');
      await human.type(form.locator('input[name="displayName"]'), USERS.riku.name);
      await human.type(form.locator('input[name="title"]'), 'りくの読書ノート');
      await human.type(form.locator('input[name="description"]'), '読んだ本の感想を書いています');
      await human.click(form.locator('button[type="submit"]'));
      await page
        .locator('a.dash-panel')
        .filter({ hasText: 'りくの読書ノート' })
        .waitFor({ timeout: 15_000 });
      ctx.mark('created');
      await human.hover(page.locator('a.dash-panel').filter({ hasText: 'りくの読書ノート' }), 2000);
    },
  },
  {
    video: 'usage',
    name: 'editor',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      ctx.mark('blog');
      await human.click(page.getByRole('button', { name: '新しい記事を書く' }));
      await page.waitForURL(/\/dashboard\/posts\//, { timeout: 15_000 });
      await settle(page);
      ctx.mark('editor-open');
      await ctx.box('meta', page.locator('.editor-meta'), page.locator('.editor-meta-sub'));
      await human.pause(800);

      await human.type(page.getByLabel('絵文字'), '🌸', { clear: true });
      await human.type(page.getByPlaceholder('記事のタイトル'), 'はじめての mAIblog', {
        clear: true,
      });
      await human.type(page.getByPlaceholder('react, cloudflare'), 'mAIblog, はじめに');
      const slug = page
        .locator('.editor-meta-sub label')
        .filter({ hasText: 'slug' })
        .locator('input');
      await human.type(slug, 'hello-maiblog', { clear: true });
      ctx.mark('meta');

      const tab = page.getByRole('tab', { name: '並べて表示' });
      if ((await tab.getAttribute('aria-selected')) !== 'true') await human.click(tab);
      const body = page.getByLabel('本文');
      await human.click(body);
      await ctx.box('preview', page.locator('.editor-preview'));
      await ctx.box('toolbar', page.locator('.editor-toolbar'));
      await ctx.box('status', page.locator('.editor-status'));
      ctx.mark('body');
      await human.typeHere(
        '今日から mAIblog でブログを書きます。\n\n## 書いてみた感想\n\nプレビューが、入力に合わせて右側に出ます。\n\n',
      );
      await human.pause(800);

      ctx.mark('toolbar');
      await human.click(page.getByRole('button', { name: 'message', exact: true }));
      await human.typeHere('メッセージ記法も、ボタンで入ります。');
      await page.keyboard.press('ControlOrMeta+End');
      await human.typeHere('\n\n');
      await human.click(page.getByRole('button', { name: 'details', exact: true }));
      await human.pause(1200);

      ctx.mark('image');
      await page.keyboard.press('ControlOrMeta+End');
      await human.typeHere('\n\n');
      const chooser = page.waitForEvent('filechooser');
      await human.click(page.getByRole('button', { name: '画像', exact: true }));
      await (await chooser).setFiles(join(ctx.repoRoot, 'docs/brand/final/ogp.png'));
      await page
        .getByText('画像をアップロード中')
        .waitFor({ state: 'detached', timeout: 20_000 })
        .catch(() => undefined);
      await human.pause(2000);

      ctx.mark('autosave');
      await human.hover(page.locator('.editor-status'), 2500);
      await page
        .locator('.editor-status[data-status="saved"]')
        .waitFor({ timeout: 15_000 })
        .catch(() => undefined);
      await human.pause(1500);
    },
  },
  {
    video: 'usage',
    name: 'review-request',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.d1.id}/review`);
      ctx.mark('review');
      const panel = page.locator('section.dash-panel').filter({ hasText: 'レビューを依頼する' });
      await human.type(
        panel.locator('label').filter({ hasText: '変更メモ' }).locator('textarea'),
        '手順の章を追加',
      );
      await human.click(panel.getByLabel('大きな変更 (major)'));
      await human.type(
        panel.locator('label').filter({ hasText: 'レビュアーへのメモ' }).locator('textarea'),
        '手順の順番を確認してください',
      );
      ctx.mark('request');
      await human.click(panel.getByRole('button', { name: 'レビュー依頼' }));
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'approve',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.workers.id}/review`);
      ctx.mark('diff');
      await human.pause(1500);
      await human.scroll(500, 1500);
      await human.pause(1200);
      const toggle = page.getByRole('button', { name: /プレビュー/ }).first();
      if (await toggle.count()) {
        await human.click(toggle);
        ctx.mark('preview');
        await human.pause(1500);
        await human.scroll(500, 1500);
      }
      ctx.mark('approve');
      const approve = page.getByRole('button', { name: '承認する' });
      await approve.scrollIntoViewIfNeeded();
      await ctx.box('approve', approve);
      await human.hover(approve, 1500);
      await human.click(approve);
      await settle(page);
      ctx.mark('approved');
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'site-publish',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.r2.id}/review`);
      ctx.mark('review');
      await human.click(page.getByRole('button', { name: '承認する' }));
      const notice = page.getByText(/承認し、サイトに公開しました/);
      await notice.waitFor({ timeout: 15_000 });
      ctx.mark('approved');
      await ctx.box('notice', notice);
      await human.hover(notice, 1200);
      // The site has it right away: open the public page.
      await human.click(page.getByRole('link', { name: '公開ページを開く' }).first());
      await settle(page);
      ctx.mark('public-page');
      await human.pause(1800);
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      await human.click(page.getByRole('tab', { name: /^公開/ }));
      const row = page.locator('.dash-list li').filter({ hasText: 'R2 で画像を配信する' });
      const badge = row.getByText(/配信待ち/);
      await badge.waitFor({ timeout: 10_000 });
      ctx.mark('published-tab');
      await ctx.box('row', row);
      await ctx.box('badge', badge);
      await human.hover(badge, 3500);
    },
  },
  {
    video: 'usage',
    name: 'deliver-now',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.r2.id}/review`);
      const section = page
        .locator('section.dash-panel')
        .filter({ has: page.getByRole('heading', { name: /^配信/ }) });
      const deliver = section.getByRole('button', { name: '今すぐ配信' });
      const withhold = section.getByRole('button', { name: '配信を取り消す' });
      const unpublish = section.getByRole('button', { name: '非公開に戻す' });
      await deliver.waitFor({ timeout: 10_000 });
      await ctx.box('delivery', section);
      ctx.mark('delivery');
      await ctx.box('buttons', deliver, withhold, unpublish);
      await human.hover(section.getByRole('heading', { name: /^配信/ }), 1800);
      ctx.mark('withhold');
      await ctx.box('withhold', withhold);
      await human.hover(withhold, 1600);
      ctx.mark('unpublish');
      await ctx.box('unpublish', unpublish);
      await human.hover(unpublish, 1600);
      ctx.mark('deliver');
      await ctx.box('deliver', deliver);
      await human.hover(deliver, 1400);
      const ok = await showConfirm(
        ctx,
        '猶予時間を待たずに、ほかのサーバーと RSS に今すぐ配信しますか? 配信は取り消せません。',
      );
      ctx.mark('confirm');
      await ctx.box('confirm', page.locator('#demo-confirm-box'));
      await human.pause(1400);
      await human.click(ok);
      await page.evaluate(() => document.getElementById('demo-confirm')?.remove());
      page.once('dialog', (dialog) => {
        ctx.log(`confirm: ${dialog.message()}`);
        void dialog.accept();
      });
      await deliver.click();
      const done = page.getByText('配信しました。');
      await done.waitFor({ timeout: 15_000 });
      ctx.mark('delivered');
      await ctx.box('done', done);
      await human.hover(done, 1200);
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      await human.click(page.getByRole('tab', { name: /^公開/ }));
      const row = page.locator('.dash-list li').filter({ hasText: 'R2 で画像を配信する' });
      await row.waitFor({ timeout: 10_000 });
      ctx.mark('published-tab');
      await ctx.box('row', row);
      ctx.log(`badge after delivery: ${await row.getByText(/配信待ち/).count()}`);
      await human.hover(row.getByText('R2 で画像を配信する').first(), 2500);
    },
  },
  {
    video: 'usage',
    name: 'public-page',
    user: null,
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/@sora');
      ctx.mark('blog');
      await human.pause(1200);
      await human.click(
        page.getByRole('link', { name: /Cloudflare Workers で始めるブログ運用/ }).first(),
      );
      await settle(page);
      ctx.mark('post');
      await human.pause(1500);
      await human.scroll(600, 2500);
      await human.pause(1500);
      await human.scroll(600, 2500);
      await human.pause(1500);
    },
  },
  {
    video: 'usage',
    name: 'mcp-consent',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const pending = await beginAuthorization(ctx.origin, 'Claude Code');
      const code = await captureCode(page);
      await page.goto(pending.authorizeUrl);
      await settle(page);
      ctx.mark('consent');
      await human.pause(1500);
      const fieldsets = page.locator('fieldset');
      await ctx.box('scopes', fieldsets.first());
      await ctx.box('blogs', fieldsets.nth(1));
      for (const scope of await fieldsets.first().locator('.consent-scope').all())
        await human.hover(scope, 700);
      const publish = page
        .locator('.consent-scope')
        .filter({ has: page.locator('input[value="posts:publish"]') });
      if (await publish.count()) {
        await ctx.box('publish', publish);
        ctx.mark('publish-scope');
        await human.hover(publish, 4000);
      }
      const expedite = page
        .locator('.consent-scope')
        .filter({ has: page.locator('input[value="posts:expedite"]') });
      if (await expedite.count()) {
        await ctx.box('expedite', expedite);
        ctx.mark('expedite-scope');
        await human.hover(expedite, 2500);
      }
      ctx.mark('blogs');
      const blog = page
        .locator('.consent-scope')
        .filter({ has: page.locator(`input[value="${ctx.seed.blogs.sora}"]`) });
      if (!(await blog.locator('input').isChecked())) await human.click(blog);
      else await human.hover(blog, 900);
      ctx.mark('approve');
      await human.click(page.getByRole('button', { name: '許可する' }));
      const token = await exchangeCode(ctx.origin, pending, await code());
      writeFileSync(tokenFile(ctx), JSON.stringify({ token }));
      await human.pause(1200);
      await open(ctx, '/dashboard/agents');
      ctx.mark('connected');
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'agent-policy',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      const card = panel(page, 'エージェント公開ポリシー');
      await card.scrollIntoViewIfNeeded();
      await human.pause(600);
      ctx.mark('policy');
      await ctx.box('card', card);
      const auto = card.locator('label').filter({ hasText: '承認なしで公開' });
      await ctx.box('auto', auto);
      await human.hover(auto, 2600);
      ctx.mark('rules');
      const fields = card.locator('label.dash-field');
      const timing = card.locator('fieldset fieldset');
      await ctx.box('rules', fields.first(), fields.nth(2), timing);
      await ctx.box('timing', timing);
      for (const field of await fields.all()) await human.hover(field.locator('input'), 1000);
      await human.hover(timing.locator('label').nth(1), 1500);
      ctx.mark('expedite');
      const expedite = card.locator('label').filter({ hasText: '配信の前倒し' });
      await ctx.box('expedite', expedite, card.getByText(/インスタンスの設定で許可されていない/));
      await human.hover(expedite, 6500);
    },
  },
  {
    video: 'usage',
    name: 'mcp-draft',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const client = await connectMcp(ctx.origin, await mcpToken(ctx));
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      ctx.mark('before');
      await human.pause(1500);
      const created = await callTool<{ post: { id: string; head_revision_id: string } }>(
        client,
        'create_draft',
        {
          blog_id: ctx.seed.blogs.sora,
          title: 'Workers のログを読むコツ',
          body_md:
            'Workers のログは、wrangler tail で流れてくる JSON を読むのが基本です。\n\n## よく見る項目\n\n- outcome\n- exceptions\n- logs\n',
        },
      );
      ctx.log(`MCP create_draft -> ${created.post.id}`);
      await page.reload();
      await settle(page);
      ctx.mark('draft-arrived');
      const row = page.getByText('Workers のログを読むコツ').first();
      await ctx.box('draft', page.locator('li').filter({ has: row }).first());
      await human.hover(row, 1500);
      await callTool(client, 'request_review', {
        revision_id: created.post.head_revision_id,
        note: '下書きを書きました。確認をお願いします。',
      });
      await human.click(row);
      await settle(page);
      ctx.mark('opened');
      await human.pause(3000);
      await client.close();
    },
  },
  {
    video: 'usage',
    name: 'suggestions',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const client = await connectMcp(ctx.origin, await mcpToken(ctx));
      const got = await callTool<{ revision: { id: string; body_md: string } }>(
        client,
        'get_post',
        {
          post_id: ctx.seed.posts.markdown.id,
        },
      );
      await callTool(client, 'suggest_edits', {
        revision_id: got.revision.id,
        suggestions: [
          {
            original_text: 'Zenn 互換の記法がそのまま使えます。',
            replacement: 'Zenn 互換の記法が、そのまま使えます。よく使うものを紹介します。',
            comment: '導入に一文足すと、記事の目的が伝わりやすくなります。',
          },
        ],
      });
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.markdown.id}`);
      const item = page.locator('li.suggestion').first();
      await item.waitFor({ timeout: 15_000 });
      ctx.mark('suggestions');
      await ctx.box('suggestion', item);
      await human.hover(item, 2500);
      await human.click(item.getByRole('button', { name: /採用/ }));
      ctx.mark('accepted');
      await human.pause(2500);
      await client.close();
    },
  },
  {
    video: 'usage',
    name: 'agents',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await mcpToken(ctx);
      await open(ctx, '/dashboard/agents');
      ctx.mark('agents');
      const revoke = page.getByRole('button', { name: /解除/ }).first();
      await ctx.box('revoke', revoke);
      await human.pause(1500);
      await human.hover(revoke, 2500);
    },
  },
  {
    video: 'usage',
    name: 'revision-settings',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.sora}`);
      const panel = page.locator('section.dash-panel').filter({ hasText: 'リビジョン表示' });
      await panel.scrollIntoViewIfNeeded();
      ctx.mark('panel');
      await ctx.box('panel', panel);
      const select = panel.locator('select').first();
      await ctx.box('level', select);
      await human.click(select);
      await page.keyboard.press('Escape');
      await select.selectOption({
        index: (await select.locator('option:not([disabled])').count()) - 1,
      });
      await settle(page);
      ctx.mark('changed');
      await human.pause(1500);
      await human.hover(panel.getByText('インスタンスの上限'), 2500);
    },
  },
  {
    video: 'usage',
    name: 'revisions',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/posts/${ctx.seed.posts.workers.id}/revisions`);
      ctx.mark('list');
      await human.pause(1500);
      await human.scroll(300, 1200);
      const restore = page.getByRole('button', { name: /復元/ }).first();
      if (await restore.count()) await human.hover(restore, 2500);
      await human.pause(1500);
    },
  },
  {
    video: 'usage',
    name: 'site-settings',
    user: 'admin',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/admin/site');
      ctx.mark('site');
      const name = page.locator('form.form label').first().locator('input');
      await human.type(name, 'そらと仲間たちのブログ', { clear: true });
      await human.click(page.getByRole('button', { name: '保存' }).first());
      ctx.mark('logo');
      const logoSlot = page.locator('li.image-slot').first();
      await logoSlot.scrollIntoViewIfNeeded();
      const chooser = page.waitForEvent('filechooser');
      await human.click(logoSlot.getByText('画像を選ぶ'));
      await (await chooser).setFiles(join(ctx.repoRoot, 'docs/brand/final/icon-512.png'));
      await human.pause(2500);
      const admin = await ctx.as('admin');
      await admin.put('/api/site', { name: 'mAIblog デモ' });
      await admin.raw('/api/site/images/logo', { method: 'DELETE' });
    },
  },
  {
    video: 'usage',
    name: 'theme',
    user: 'admin',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/admin/site');
      const panel = page.locator('.theme-import');
      await panel.scrollIntoViewIfNeeded();
      await human.pause(1000);
      await ctx.box('import', panel);
      ctx.mark('import');
      const chooser = page.waitForEvent('filechooser');
      await human.click(panel.locator('input[type="file"]'));
      await (await chooser).setFiles(join(ctx.stateDir, 'yozakura-theme.zip'));
      await human.click(panel.getByRole('button', { name: 'インポート' }));
      const item = page.locator('li.theme-item').filter({ hasText: '夜桜' });
      await item.waitFor({ timeout: 15_000 });
      ctx.mark('imported');
      await human.click(item.getByRole('button', { name: 'プレビュー' }));
      await page.locator('.theme-preview iframe').waitFor({ timeout: 15_000 });
      await human.pause(1000);
      await page.locator('.theme-preview').scrollIntoViewIfNeeded();
      ctx.mark('preview');
      await human.pause(3500);
      await item.scrollIntoViewIfNeeded();
      await human.click(item.getByRole('button', { name: '適用' }));
      ctx.mark('applied');
      await human.pause(1500);
      await open(ctx, '/');
      ctx.mark('home');
      await human.pause(2500);
      // Put the default theme back so later scenes keep the standard look.
      await (await ctx.as('admin')).post('/api/themes/default/activate');
    },
  },
  {
    video: 'usage',
    name: 'follow',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/@kai');
      ctx.mark('blog');
      const button = page.locator('.follow button').first();
      await human.hover(button, 1200);
      if ((await button.getAttribute('aria-pressed')) !== 'true') await human.click(button);
      ctx.mark('followed');
      await human.pause(2000);
    },
  },
  {
    video: 'usage',
    name: 'my-page',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const sora = await ctx.as('sora');
      await sora.post('/api/follows', { blogId: ctx.seed.blogs.kai }).catch(() => undefined);
      await open(ctx, '/me');
      ctx.mark('timeline');
      await ctx.box(
        'timeline',
        page.getByRole('heading', { name: 'タイムライン' }).locator('xpath=..'),
      );
      await human.pause(1500);
      await human.scroll(400, 2000);
      await human.pause(2000);
    },
  },
  {
    video: 'usage',
    name: 'org-members',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.org}`);
      const members = page.getByRole('heading', { name: 'メンバー', exact: true });
      await members.scrollIntoViewIfNeeded();
      ctx.mark('members');
      await ctx.box('members', members.locator('xpath=..'));
      await human.hover(members, 1500);
      const role = page
        .locator('select')
        .filter({ has: page.locator('option[value="editor"]') })
        .first();
      if (await role.count()) await human.hover(role, 2000);
      await human.pause(1500);
    },
  },
  {
    video: 'usage',
    name: 'org-invite',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, `/dashboard/blogs/${ctx.seed.blogs.org}`);
      const heading = page.getByRole('heading', { name: 'メンバーを招待' });
      await heading.scrollIntoViewIfNeeded();
      const form = heading.locator('xpath=..').locator('form').first();
      ctx.mark('invite');
      await ctx.box('invite', heading.locator('xpath=..'));
      await human.type(form.locator('input[name="email"]'), USERS.riku.email);
      await form.locator('select[name="role"]').selectOption('author');
      await human.click(form.getByRole('button', { name: '招待' }));
      ctx.mark('pending');
      await human.pause(2500);
    },
  },
  {
    video: 'usage',
    name: 'org-offer',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const peer = await ctx.peer();
      const ren = await peerLogin(peer.origin);
      await open(ctx, `/dashboard/posts/${peer.post.id}/syndication`);
      const placements = panel(page, 'ほかのサーバーの Org に掲載');
      ctx.mark('syndication');
      const input = page.getByLabel('掲載を申請する Org');
      await ctx.box('offer-form', input);
      await human.type(input, PEER_ORG_ADDRESS);
      await human.click(page.getByRole('button', { name: '掲載を申請' }));
      const row = placements.locator('li').first();
      await row.waitFor({ timeout: 20_000 });
      ctx.mark('offered');
      await ctx.box('placement', row);
      await human.hover(row.locator('.dash-badge'), 1200);

      // The Offer travels through the queues of both instances.
      await until('the submission on the peer', async () => {
        const { submissions } = await ren.get<{ submissions: Array<{ status: string }> }>(
          `/api/plugins/activitypub/blogs/${peer.blogs.org}/submissions`,
        );
        return submissions.some((s) => s.status === 'pending') ? true : undefined;
      });
      await ctx.switchTo(ren);
      await open(ctx, `/dashboard/blogs/${peer.blogs.org}/federation`, peer.origin);
      ctx.mark('peer-review');
      const pending = panel(page, /掲載の申請/)
        .locator('li')
        .first();
      await ctx.box('submission', pending);
      await human.hover(pending.locator('a.dash-title-link'), 1200);
      await human.click(pending.getByRole('button', { name: '掲載する' }));
      await panel(page, /掲載中の記事/)
        .locator('li')
        .first()
        .waitFor({ timeout: 20_000 });
      ctx.mark('accepted');
      await human.pause(1200);

      await open(ctx, `/@${PEER_ORG}`, peer.origin);
      const listed = page.locator('section.syndicated');
      await listed.scrollIntoViewIfNeeded();
      await human.pause(400);
      ctx.mark('org-page');
      await ctx.box('listed', listed);
      await human.hover(listed.locator('a').first(), 2500);
    },
  },
  {
    video: 'usage',
    name: 'edit-grant',
    user: 'sora',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      const peer = await ctx.peer();
      const ren = await peerLogin(peer.origin);
      const sora = await ctx.as('sora');
      await open(ctx, `/dashboard/posts/${peer.post.id}/syndication`);
      const grants = panel(page, '編集の委任');
      await grants.scrollIntoViewIfNeeded();
      ctx.mark('grant-form');
      await ctx.box('grant-form', grants.locator('form'));
      await human.type(grants.getByLabel('委任先の Org'), PEER_ORG_ADDRESS);
      await human.hover(grants.getByRole('checkbox').nth(1), 600);
      await human.hover(grants.locator('select'), 900);
      await human.click(grants.getByRole('button', { name: '委任する' }));
      const grantRow = grants.locator('li').first();
      await grantRow.waitFor({ timeout: 20_000 });
      ctx.mark('granted');
      await ctx.box('grant', grantRow);
      await human.hover(grantRow.locator('.dash-badge'), 1000);

      const grantId = await until('the grant on the peer', async () => {
        const { grants: received } = await ren.get<{
          grants: Array<{ id: string; state: string }>;
        }>(`/api/plugins/activitypub/remote-grants?blogId=${peer.blogs.org}`);
        return received.find((g) => g.state === 'active')?.id;
      });
      await ctx.switchTo(ren);
      await open(ctx, `/dashboard/remote/${grantId}`, peer.origin);
      await page.getByLabel('本文 (Markdown)').waitFor({ timeout: 20_000 });
      ctx.mark('remote-editor');
      const body = page.getByLabel('本文 (Markdown)');
      await human.click(body);
      await page.keyboard.press('ControlOrMeta+End');
      await human.typeHere('\n勉強会で試した設定を追記しました。\n');
      await human.click(page.getByRole('button', { name: '下書きを保存' }));
      const notice = page.getByRole('status').filter({ hasText: /r\d+ として保存しました/ });
      await notice.waitFor({ timeout: 20_000 });
      ctx.log(`save notice: ${(await notice.textContent())?.trim()}`);
      await notice.scrollIntoViewIfNeeded();
      ctx.mark('remote-saved');
      await ctx.box('saved', notice);
      await human.hover(notice, 2000);

      await ctx.switchTo(sora);
      await open(ctx, `/dashboard/posts/${peer.post.id}/revisions`);
      const delegated = page.locator('tr').filter({ hasText: '委任:' }).first();
      await delegated.waitFor({ timeout: 20_000 });
      ctx.mark('revisions');
      await ctx.box('delegated', delegated);
      await human.hover(delegated.getByText('委任:'), 2000);

      await open(ctx, `/dashboard/posts/${peer.post.id}/syndication`);
      const row = panel(page, '編集の委任').locator('li').first();
      await row.scrollIntoViewIfNeeded();
      ctx.mark('revoke');
      const revoke = row.getByRole('button', { name: '取り消す' });
      await ctx.box('revoke', revoke);
      await human.click(revoke);
      await row.getByText('取り消し済み').waitFor({ timeout: 20_000 });
      ctx.mark('revoked');
      await human.hover(row.locator('.dash-badge'), 1800);
    },
  },
  {
    video: 'setup',
    name: 'site-basics',
    user: 'admin',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/admin/site');
      ctx.mark('site');
      const general = page.locator('form.form').first();
      const name = general.locator('label').first();
      await ctx.box('name', name);
      // Paced to the narration: サイト名 at about 8.1 s, 登録方式 8.8 s, 猶予時間 11.3 s, ゼロ 13.6 s.
      await human.pause(7300);
      ctx.mark('name');
      await human.hover(name.locator('input'), 700);
      const registration = page.getByRole('heading', { name: '登録方式' }).locator('xpath=..');
      ctx.mark('registration');
      await ctx.box('registration', registration);
      await human.hover(registration.locator('label.check').first(), 1000);
      const grace = general.locator('label').filter({ hasText: /までの猶予/ });
      ctx.mark('grace');
      await ctx.box('grace', grace, grace.locator('xpath=following-sibling::p[1]'));
      const input = grace.locator('input');
      await human.hover(input, 600);
      // Shows what zero means without saving it (the other scenes rely on the 10 minute grace).
      await human.type(input, '0', { clear: true });
      ctx.mark('zero');
      await human.pause(5500);
    },
  },
  {
    video: 'setup',
    name: 'registration-mode',
    user: 'admin',
    status: 'ready',
    async run(ctx) {
      const { page, human } = ctx;
      await open(ctx, '/admin/site');
      const heading = page.getByRole('heading', { name: '登録方式' });
      await heading.scrollIntoViewIfNeeded();
      ctx.mark('panel');
      const panel = heading.locator('xpath=..');
      await ctx.box('panel', panel);
      for (const option of await panel.locator('label.check').all()) await human.hover(option, 900);
      await human.click(panel.locator('label.check').first());
      await human.click(panel.getByRole('button').last());
      ctx.mark('saved');
      await human.pause(2000);
    },
  },
];
