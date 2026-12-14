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

## DB スキーマを変えたとき

```sh
pnpm db:generate        # drizzle-kit generate → packages/db/migrations
pnpm db:migrate:local   # wrangler d1 migrations apply DB --local
```

`apps/web/wrangler.jsonc` のバインディングを変えたら `pnpm --filter @m-ai-blog/web cf-typegen` で `worker-configuration.d.ts` を更新します。

## メモ

- `wrangler.jsonc` の D1 / KV の ID はローカル用のプレースホルダです。デプロイ前に実際の ID に置き換えてください。
- `@cloudflare/vite-plugin` は v1 系 (1.72.x) に固定しています。v2 は `cloudflare.config.ts` と `cf` CLI 前提で、Waku 1.0.0-rc.6 の Cloudflare アダプタ (wrangler 設定を前提にした build) と組み合わせられないためです。
- `waku` と `react` はバージョンを完全に固定しています (design.md §1.1)。
