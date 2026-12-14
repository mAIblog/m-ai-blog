# m-ai-blog

AI と推敲し、MCP で投稿でき、ブログ同士でフォローできるブログ基盤。設計は [docs/design.md](docs/design.md)。

## 構成

| パス              | 内容                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | Waku 1.0 rc (Cloudflare アダプタ + `@cloudflare/vite-plugin`)。`/api` `/mcp` `/oauth` `/.well-known` `/inbox` `/users/*` は `packages/server` に振り分ける |
| `packages/server` | Hono アプリ (Waku 非依存)。`/api/health`、Better Auth (`/api/auth/*`)、セッションミドルウェア                                                              |
| `packages/core`   | ドメイン型、ポート (BlobStore / JobQueue / KeyValueStore)、リビジョン表示設定の解決                                                                        |
| `packages/db`     | Drizzle スキーマ (D1 / SQLite) とマイグレーション (`packages/db/migrations`)                                                                               |

## 必要なもの

- Node.js 24 (mise で管理)
- pnpm 12

Vite+ (`vp`) と Wrangler はルートの devDependencies に入っているので、グローバルインストールは不要です (`pnpm exec vp ...` / `pnpm exec wrangler ...`)。

## 初回セットアップ

```sh
pnpm install
cp apps/web/.dev.vars.example apps/web/.dev.vars   # BETTER_AUTH_SECRET を書き換える
pnpm db:migrate:local                               # ローカル D1 にマイグレーションを適用
```

GitHub ログインを使うときは `apps/web/.dev.vars` に `GITHUB_CLIENT_ID` と `GITHUB_CLIENT_SECRET` を設定します (両方あるときだけ有効)。

## 開発

```sh
pnpm dev          # waku dev (workerd 上で動く。http://localhost:3000)
pnpm test         # vp test (Vitest)
pnpm check        # vp check (フォーマット + lint + 型チェック)
pnpm check:fix    # フォーマットと lint の自動修正
pnpm typecheck    # tsc でパッケージごとに型チェック
pnpm build        # apps/web を waku build
```

ビルド結果をローカルの Wrangler で動かす:

```sh
pnpm build
pnpm --filter @m-ai-blog/web start   # wrangler dev (http://localhost:8787)
```

## AI エージェント (MCP) をつなぐ

`/mcp` は MCP サーバー (Streamable HTTP、ステートレス) です。認可は OAuth 2.1 (動的クライアント登録 + PKCE) で、
ブラウザでログインして同意画面 (`/dashboard/agents/consent`) から許可する操作と対象ブログを選びます。
接続の一覧と解除はダッシュボードの「接続中のエージェント」(`/dashboard/agents`) にあります。

Claude Code から (ローカル):

```sh
claude mcp add --transport http m-ai-blog http://localhost:3000/mcp
# Claude Code で /mcp → m-ai-blog → Authenticate。ブラウザで同意すると接続されます
```

- スコープ: `posts:read` (必須) / `drafts:write` / `assets:write` / `review:request` / `posts:publish`。
  `posts:publish` は同意画面で既定オフです。さらにブログ設定の「エージェント公開ポリシー」(既定オフ、1 日の上限、許可トピック、猶予時間) を満たしたときだけ、承認なしで公開を**予約**できます。
- 承認 (approve) と修正提案の採用・却下は Web のセッションからしかできません。
- OAuth のクライアント・グラント・トークンは KV の `OAUTH_KV` に保存されます。
- 発行者 (issuer) と MCP のリソース URL は `BETTER_AUTH_URL` (未設定ならリクエストのオリジン) から決まります。
  ビルド結果を `wrangler dev` で試すときは `BETTER_AUTH_URL` と同じポートで起動してください:
  `pnpm --filter @m-ai-blog/web start -- --port 3000`。
- `/preview/:token` は未公開リビジョンの署名付き一時 URL です (ログイン不要、noindex)。署名鍵は `PREVIEW_SECRET`、未設定なら `BETTER_AUTH_SECRET` を使います。

実際の MCP クライアントで一通り確かめるスモークテスト (起動中のローカル worker に対して実行。サインアップできる状態の DB が必要です):

```sh
node packages/server/scripts/mcp-smoke.ts http://localhost:3000
```

## プラグインと連合 (ActivityPub)

- ネイティブプラグインは `apps/web/mai.config.ts` に並べてビルド時に組み込みます (`packages/plugin-sdk` の `definePlugin`: フック、ルート、独自マイグレーション、MCP ツール、Markdown 拡張、設定スキーマ)。
  有効 / 無効と設定はインスタンス管理者が `/admin/plugins` で切り替えます。プラグインの独自テーブルは初回利用時に作られます (`plugin_migrations` で管理)。
- `plugins/activitypub` (既定で有効) は Fedify でブログを Actor (ユーザー = Person、Org = Group) として公開し、記事を `Article` で配信します。
  フォローと新着は `/me` (マイページ)、ブログページにフォローボタンとフォロワー数があります。
- 配送と受信は Queue `FEDERATION_QUEUE` (`m-ai-blog-federation`) を使います。デプロイ前に作成してください。
- サーバーをまたいだ Org への掲載 (Offer → Accept → Group の Announce) と、記事単位の編集の委任 (HTTP Signatures、`/api/federated/posts/:id`) も同じプラグインが担います。
  著者側は記事の「連携・委任」タブ、Org 側はブログの「ほかのサーバーとの連携」から使います。
- ローカルの 2 インスタンスで連合・掲載・委任編集を試す手順は [docs/federation-dev.md](docs/federation-dev.md)。

## DB スキーマを変えたとき

```sh
pnpm db:generate        # drizzle-kit generate → packages/db/migrations
pnpm db:migrate:local   # wrangler d1 migrations apply DB --local
```

`apps/web/wrangler.jsonc` のバインディングを変えたら `pnpm --filter @m-ai-blog/web cf-typegen` で `worker-configuration.d.ts` を更新します。

## メモ

- `wrangler.jsonc` の D1 / KV (`KV`, `OAUTH_KV`) の ID はローカル用のプレースホルダです。デプロイ前に実際の ID に置き換えてください。
- `@cloudflare/vite-plugin` は v1 系 (1.72.x) に固定しています。v2 は `cloudflare.config.ts` と `cf` CLI 前提で、Waku 1.0.0-rc.6 の Cloudflare アダプタ (wrangler 設定を前提にした build) と組み合わせられないためです。
- `waku` と `react` はバージョンを完全に固定しています (design.md §1.1)。
- `agents` は pnpm の `minimumReleaseAge` を満たす 0.36.0 に固定しています。`@modelcontextprotocol/server` / `client` はその peer に合わせて 2.4.0 です。
- `@cloudflare/workers-oauth-provider` と `agents/mcp/server` はトップレベルで `cloudflare:workers` を読むため、サーバー側では動的 import しています (Waku の SSG が Node で動くため)。テストでは `packages/server/test-shims/cloudflare-workers.ts` に差し替えています。
