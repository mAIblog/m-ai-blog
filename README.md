# m-ai-blog (mAIblog)

AI と推敲し、MCP で投稿でき、ブログ同士でフォローできる、Zenn ライクな個人・小規模チーム向けブログ基盤です。
Cloudflare Workers (D1 / R2 / KV / Queues) の上で動きます。設計の詳細は [docs/design.md](docs/design.md)、バックアップと復旧などの運用手順は [docs/operations.md](docs/operations.md)。

## 機能

- **執筆と公開**: Zenn 互換 Markdown (数式、コードハイライト、メッセージ / アコーディオン、埋め込み)、R2 への画像アップロード、自動保存、追記のみのリビジョン、リビジョン間の差分。記事ページの目次は見出し (h2 / h3) が 2 つ以上あるときに表示し、エディタの「目次を表示する」で記事ごとにオフにできます (frontmatter に `toc: false` を保存。オンに戻すとキーを消します)。記事の frontmatter はエディタの欄 (絵文字・トピック・目次) の値が使われ、本文の先頭に `---` で書いた frontmatter は表示時に取り除かれるだけで `toc` などの値は読みません。
- **承認フロー**: 下書き → レビュー依頼 → 承認 (リビジョン単位) → サイトに公開 → 猶予時間のあと、ほかのサーバー (ActivityPub) と RSS に配信。承認するとサイトにはすぐ公開され (公開日時の指定があればその時刻)、取り返せない配信だけを猶予時間 (分、管理画面のサイト設定で 0〜10080、0 なら承認後すぐ配信) のあとに行います。配信待ちの間は、承認できる人が「今すぐ配信」「配信を取り消す」(サイトには残す。あとで「配信する」で再開)「非公開に戻す」(配信前なので Delete は送らない) を選べます。猶予中に更新して承認した場合も、配信は最後のリビジョンの 1 回だけです。承認後に本文が変わると承認は無効になります。承認と配信の操作は Web のセッションからしかできません。
- **リビジョン表示**: 公開ページに「最終更新」「更新履歴」「リビジョンの差分」を出すかを、インスタンス → ブログ → 記事の順に設定 (上限はインスタンスが決める)。
- **AI エージェント (MCP)**: `/mcp` の MCP サーバーと OAuth 2.1 (動的クライアント登録 + PKCE)。下書きの作成・更新、修正提案、プレビュー、画像アップロード、レビュー依頼、(二重のオプトインで) 公開、(さらに管理者とブログの許可で) 配信の前倒し。
- **ユーザーと Org**: 招待制 / 承認制 / 公開の登録方式、インスタンス管理者、Org (owner / admin / editor / author)。
- **問い合わせフォーム** (任意、既定は無効): インスタンスの運営者あて (`/contact`、サイト設定で有効化) と、ブログごと (`/@handle/contact`、ブログ設定で有効化) の 2 種類。ページには誰あての問い合わせかを明記します (運営者のフォームは「各ブログの記事や著者への問い合わせは受け付けていない」、ブログのフォームは「サイトの運営者への問い合わせではない」)。受け取り方はメール (確認済みアドレスを持つ管理者・ブログのオーナー/管理者から選ぶ。自由な宛先は入力できない) と Webhook (署名つき JSON / Slack / Discord) のどちらか、または両方。Cloudflare Turnstile、送信元 IP ごとの Rate Limiting、フォームごとの 1 日 50 件の上限、honeypot でスパムを防ぎます。内容は Queue で配送し、D1 には保存しません。
- **利用規約とプライバシーポリシー**: サイト設定で Markdown で書き、`/terms` と `/privacy` で公開。設定したものだけフッターと新規登録の画面にリンクが出て、両方あると登録ボタンが「利用規約とプライバシーポリシーに同意して登録」になります。保存する情報と削除の方法をまとめた日本語の雛形を挿入できます。
- **エクスポートとアカウントの削除**: ブログごとに記事の Markdown と画像を zip でエクスポート (`/api/blogs/<id>/export`)。アカウント設定 (`/account`) から、本人確認 (パスワード・パスキー・確認メール) とブログのハンドルの入力でアカウントを削除できます。自分だけのブログは記事・画像ごと消え、ほかのサーバーのフォロワーには記事とアカウントの `Delete` が届きます。ほかにオーナーがいる Org からは外れるだけで、オーナーが自分だけの Org があると先にオーナーを移す必要があります。インスタンスの最後の管理者は削除できません。
- **テーマ**: デザイントークン + CSS のテーマ (`theme.json`、zip でインポート / エクスポート)、サイト名・ロゴ・ファビコン・OGP 画像の差し替え、ブログごとのアクセントカラー。
- **フィード**: インスタンスとブログごとの RSS / Atom (配信済みの記事だけ。猶予時間中の記事は載りません)。
- **検索エンジン向け**: `/sitemap.xml` (サイトのトップ、記事のあるブログのトップ、配信済みの記事。`lastmod` は公開リビジョンの日時、翻訳は `hreflang` の alternates。猶予時間中・配信を取り消した記事・プレビュー・正規 URL がほかのサイトにある取り込み記事は載せません。5 万件を超えると `/sitemap.xml?page=N` に分けた sitemap index になります。キャッシュ 1 時間) と `/robots.txt` (`/dashboard` `/admin` `/preview` `/api` `/mcp` `/oauth` を Disallow し、Sitemap の行を出します)。
- **モデレーション**: ユーザーはリモートのアカウントやサーバーをブロックでき (自分のブログへのフォローを拒否し、今のフォロワーからも外し、タイムラインから除きます)、公開記事・リモートの投稿・フォロワーを理由を選んで通報できます (1 時間 5 件・24 時間 20 件まで)。管理者は `/admin/moderation` で通報に対応し (対応済み・却下・記事の非公開化・ユーザーの停止・サーバーのブロック)、サーバーをブロックすると受信も送信もしなくなり、フォロー関係も解除されます。
- **プラグイン (ネイティブ)**: フック、ゲート、ルート、独自テーブル、MCP ツール、Markdown 拡張、設定画面、ジョブ、ポート。
  - `activitypub` (既定で有効): ブログを ActivityPub の Actor として公開し、記事を `Article` で配信。リモートのブログのフォロー、マイページの新着、サーバーをまたいだ Org への掲載と編集の委任。
  - `i18n` (既定で有効): 記事の翻訳バージョン (言語ごとのバージョンを翻訳グループで束ねる)、公開ページの言語切り替えと `hreflang`、MCP ツール `translate_post`。
  - `zenn-import` (既定で有効): Zenn の記事の取り込み (GitHub 連携リポジトリ / zip / Zenn のユーザー名 / Markdown ファイル)、MCP ツール `import_zenn`。
  - `kumihimo` (既定で無効): 言語が `kumihimo` のコードブロックを [kumihimo](https://kumihimo.love-rox.cc) の AV 系統図 (SVG) にする。

## アーキテクチャ

```
                 ブラウザ / MCP クライアント / 他の ActivityPub サーバー
                                   │
                    ┌──────────────▼───────────────┐
                    │  Cloudflare Worker (1 つ)     │
                    │  apps/web  (Waku 1.0 rc)      │
                    │   └ waku.server.tsx           │
                    │      ├ /api /mcp /oauth        │──┐
                    │      │ /.well-known /inbox …   │  │ packages/server (Hono)
                    │      │  → packages/server      │  │  ├ OAuth (workers-oauth-provider)
                    │      └ それ以外 → Waku (RSC)   │  │  ├ MCP (createMcpHandler)
                    └──────────────┬───────────────┘  │  ├ Better Auth
                                   │                  │  └ PluginHost → plugins/*
                                   ▼                  │
                    packages/core (ドメイン・サービス・ポート) ◀─┘
                       │            │             │
             packages/db       packages/markdown  packages/theme
             (Drizzle, D1)     (Zenn 互換)         (theme.json / CSS)
                       │
     D1 (DB) ─ R2 (MEDIA) ─ KV (KV, OAUTH_KV) ─ Queues (JOBS, FEDERATION_QUEUE)
```

| パス                  | 内容                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`            | Waku 1.0 rc (Cloudflare アダプタ + `@cloudflare/vite-plugin`)。公開ページ、ダッシュボード、管理画面。`mai.config.ts` で組み込むプラグインを決める |
| `packages/server`     | Hono アプリ (Waku 非依存)。REST API、Better Auth、OAuth、MCP、フィード、Queue の処理、プラグインの組み込み                                        |
| `packages/core`       | ドメインとサービス (記事、リビジョン、承認、提案、Org、フォロー、委任)、ポート、フック                                                            |
| `packages/db`         | Drizzle スキーマ (D1 / SQLite) とマイグレーション (`packages/db/migrations`)                                                                      |
| `packages/markdown`   | Zenn 互換 Markdown レンダラとサニタイズ                                                                                                           |
| `packages/theme`      | テーマのスキーマ、CSS のサニタイズ、組み込みテーマ                                                                                                |
| `packages/plugin-sdk` | `definePlugin` / `defineConfig`、プラグインホスト、メッセージ辞書                                                                                 |
| `plugins/activitypub` | ActivityPub (Fedify)                                                                                                                              |
| `plugins/i18n`        | 記事の翻訳バージョン                                                                                                                              |
| `plugins/kumihimo`    | kumihimo の AV 系統図 (コードブロックを SVG に)                                                                                                   |

## 必要なもの

- Node.js 24 (mise で管理)
- pnpm 12

Vite+ (`vp`) と Wrangler はルートの devDependencies に入っているので、グローバルインストールは不要です (`pnpm exec vp ...` / `pnpm exec wrangler ...`)。

## ローカル開発

### 初回セットアップ

```sh
pnpm install
cp apps/web/.dev.vars.example apps/web/.dev.vars   # BETTER_AUTH_SECRET を書き換える
pnpm db:migrate:local                               # ローカル D1 にマイグレーションを適用
```

GitHub ログインを使うときは `apps/web/.dev.vars` に `GITHUB_CLIENT_ID` と `GITHUB_CLIENT_SECRET` を設定します (両方あるときだけ有効。GitHub OAuth App の Authorization callback URL は `http://localhost:3000/api/auth/callback/github`)。
ローカルではメール (パスワード再設定、メールアドレス確認、メール変更、招待) は送信されず、本文とリンクが `pnpm dev` / `wrangler dev` のコンソールに出力されます。パスキーはブラウザの都合で `http://localhost:3000` (BETTER_AUTH_URL と同じオリジン) で開いたときだけ登録・ログインできます。
最初の管理者になるには、どの環境でも原則 `BOOTSTRAP_TOKEN` が必要です。ローカル開発では `.dev.vars` の `ALLOW_INSECURE_LOCAL_BOOTSTRAP=true` (`.dev.vars.example` に入っています) により、`BETTER_AUTH_URL` が localhost のときに限って最初にサインアップしたユーザーが管理者になります。このフラグは localhost 以外の URL では無視されます。

### コマンド

```sh
pnpm dev          # waku dev (workerd 上で動く。http://localhost:3000)
pnpm test         # vp test (Vitest)
pnpm check        # vp check (フォーマット + lint + 型チェック)
pnpm check:fix    # フォーマットと lint の自動修正
pnpm typecheck    # tsc でパッケージごとに型チェック
pnpm build        # apps/web を waku build
```

ビルド結果をローカルの Wrangler で動かすときは、`BETTER_AUTH_URL` (既定 `http://localhost:3000`) と同じポートで起動します:

```sh
pnpm build
pnpm --filter @m-ai-blog/web start -- --port 3000   # wrangler dev (ローカルのみ)
```

- `apps/web/.dev.vars` の `PUBLISH_MODE=immediate` (`.dev.vars.example` に入っています) はローカル専用で、人間の承認の直後に公開します。`wrangler.jsonc` には書かないので、本番では常に Queue 経由の公開予約になります。
- ページを追加・削除したら `pnpm dev` を一度起動すると `apps/web/src/pages.gen.ts` (ルートの型) が再生成されます。
- `videos/` は独立したプロジェクトで、ルートの `vp check` の対象外です。

### DB スキーマを変えたとき

```sh
pnpm db:generate        # drizzle-kit generate → packages/db/migrations
pnpm db:migrate:local   # wrangler d1 migrations apply DB --local
```

`apps/web/wrangler.jsonc` のバインディングを変えたら `pnpm --filter @m-ai-blog/web cf-typegen` で `worker-configuration.d.ts` を更新します。
プラグインの独自テーブルは Drizzle のマイグレーションには含めず、プラグインの `migrations` で初回利用時に作られます (`plugin_migrations` で管理)。

## 本番デプロイ (Cloudflare)

以下は手順の説明です。実行するとリモートのリソースが作られ、課金対象になることがあります。

1. リソースを作る (名前は `wrangler.jsonc` に合わせる):

   ```sh
   cd apps/web
   pnpm exec wrangler d1 create m-ai-blog                 # → database_id を wrangler.jsonc の d1_databases に
   pnpm exec wrangler r2 bucket create m-ai-blog-media
   pnpm exec wrangler kv namespace create KV              # → id を kv_namespaces の KV に
   pnpm exec wrangler kv namespace create OAUTH_KV        # → id を kv_namespaces の OAUTH_KV に
   pnpm exec wrangler queues create m-ai-blog-jobs
   pnpm exec wrangler queues create m-ai-blog-federation  # 名前に "federation" を含めること
   ```

2. `apps/web/wrangler.jsonc` を本番用にする:
   - D1 / KV の ID をプレースホルダから実際の ID に置き換える。
   - `vars.BETTER_AUTH_URL` を公開 URL (例: `https://blog.example.com`) にする。Actor の URL、OAuth の issuer、MCP のリソース URL はここから決まるので、公開後は変えないでください。
   - 独自ドメインを使うなら `routes` を追加する。
   - メール送信 (Cloudflare Email Sending) を使うなら、送信ドメインを Email Sending に登録し (`pnpm exec wrangler email sending enable <domain>`)、`"send_email": [{ "name": "EMAIL" }]` バインディングと `vars.MAIL_FROM` (例: `"mAIblog <noreply@maiblog.dev>"`。アドレスは登録済みドメインのもの) を追加する。公式インスタンスの `env.production` には両方入っています。どちらかが無いとメールは送られずログに出力されるだけで、パスワード再設定などがメールで届きません。
   - パスキーの rpID は `BETTER_AUTH_URL` のホスト名になります。URL を変えると登録済みのパスキーは使えなくなります。
   - 問い合わせフォームを使うなら: Cloudflare のダッシュボードで Turnstile のウィジェットを作り (ホスト名に公開ドメインを登録)、サイトキーを `vars.TURNSTILE_SITE_KEY` に、シークレットキーを secret の `TURNSTILE_SECRET_KEY` に設定します。両方が無いと問い合わせフォームは有効にできず、ページも出ません (fail closed)。送信元 IP ごとの上限 `CONTACT_LIMITER` (60 秒に 5 回、`namespace_id` 4103) は `ratelimits` に入っています (リアクションのユーザーごとの上限 `REACTION_LIMITER` (60 秒に 30 回、`namespace_id` 4105) も同じ場所です)。ローカルでは `.dev.vars.example` にある Cloudflare 公式のテスト用キーを使えます (公開 URL の構成ではテスト用キーは未設定とみなします)。メールで受け取るには `EMAIL` と `MAIL_FROM` の設定が要ります (無ければ Webhook だけで受け取れます)。
   - アクセス解析 (任意): Cloudflare のダッシュボードの Web Analytics で「Add a site」から公開ホスト名を登録し、「Manage site」の JS スニペットにある `data-cf-beacon` の `token` の値を `vars.CF_WEB_ANALYTICS_TOKEN` に設定すると、公開ページにビーコンが入ります (Cookie は使いません。プレビュー・ダッシュボード・管理画面・ログイン画面には入れません)。Cloudflare にプロキシされたドメインでは、サイトの追加で既定になる自動の埋め込みだと全ページに入ってしまうので、「Manage site」で「Enable with JS Snippet installation」に切り替えてください。詳しくは [docs/operations.md](docs/operations.md) の「アクセス解析」。
   - サイト内検索の送信元 IP ごとの上限 `SEARCH_LIMITER` (60 秒に 20 回、`namespace_id` 4104) も `ratelimits` に入っています。無くても検索は動きますが、上限がかかりません。
   - MCP のバースト制限用の `ratelimits` (`MCP_CALL_LIMITER` 60 回 / 60 秒、`MCP_WRITE_LIMITER` 10 回 / 60 秒) は作成するリソースが無く、`namespace_id` はアカウント内で一意な任意の整数です (同じアカウントの別の Worker と重ならない値にする)。`env` ごとに書く必要があります。無くても KV で代わりに数えます。

3. シークレットを登録する:

   ```sh
   pnpm exec wrangler secret put BETTER_AUTH_SECRET     # 32 文字以上のランダムな文字列
   pnpm exec wrangler secret put BOOTSTRAP_TOKEN        # 必須。初期管理者トークン (例: openssl rand -hex 32 の出力)
   pnpm exec wrangler secret put PREVIEW_SECRET         # 任意 (未設定なら BETTER_AUTH_SECRET)
   pnpm exec wrangler secret put GITHUB_CLIENT_ID       # 任意 (GitHub ログイン)
   pnpm exec wrangler secret put GITHUB_CLIENT_SECRET   # 任意
   pnpm exec wrangler secret put TURNSTILE_SECRET_KEY   # 任意 (問い合わせフォーム)
   ```

   GitHub OAuth App の Authorization callback URL は `<公開 URL>/api/auth/callback/github` です。両方の secret があるときだけ、ログイン・登録画面に「GitHub でログイン」が出ます (`/api/auth-config` で判定)。GitHub 経由の登録にも、登録方式 (招待 / 承認 / 公開) と `BOOTSTRAP_TOKEN` の規則がメール登録と同じように効きます。

   メールを送る設定 (`EMAIL` + `MAIL_FROM`) のインスタンスでは、メールアドレスを確認していないアカウントはパスワードでログインできません (インスタンス管理者を除きます。ログインを試みると確認メールを送り直します)。登録時に確認メールが送られ、登録直後も確認リンクを開いた後も自動ではログインしないので、確認後にあらためてログインしてください。未確認のアカウントでは、パスキーの追加・GitHub の連携、記事の公開承認・エージェントによる公開・委任公開・公開権限の付与、招待の発行ができません。詳しくは [docs/design.md](docs/design.md) の「7.4 認証」を見てください。同じ宛先へのメールは 1 分に 1 通、1 日 10 通までです (KV で数えます)。

   `FEDERATION_ALLOW_PRIVATE_ADDRESS` は開発専用です。本番では設定しないでください。

   `BOOTSTRAP_TOKEN` は、公開直後に第三者が先にサインアップして管理者を奪うのを防ぎます。管理者がまだいない間は、このトークンを示した登録だけが管理者になり、それ以外の登録は (登録方式が「公開」でも) 「まだ管理者が作成されていません」で拒否されます。
   `BOOTSTRAP_TOKEN` が未設定のときは、すべての登録を拒否します (`BETTER_AUTH_URL` が未設定・不正な場合も本番扱いです)。`ALLOW_INSECURE_LOCAL_BOOTSTRAP` は本番では設定しないでください。管理者ができたあとはトークンは使われません (残しておいても、削除しても構いません)。

4. リモートの D1 にマイグレーションを適用する (本番のスキーマを変更します。2 回目以降は、先に [docs/operations.md](docs/operations.md) の「migration を適用する前に」の手順で Time Travel のブックマークを記録してください):

   ```sh
   pnpm exec wrangler d1 migrations apply DB --remote
   ```

5. ビルドしてデプロイする:

   ```sh
   pnpm build
   pnpm exec wrangler deploy
   ```

6. `https://<公開 URL>/signup?bootstrap=<BOOTSTRAP_TOKEN>` を開いてサインアップします (トークンは入力欄に自動で入り、アドレスバーからは消えます。入力欄に直接貼ってもかまいません)。このアカウントがインスタンス管理者になります。続けて `/admin/site` でサイト名などを、`/admin/plugins` でプラグインを設定します。登録方式を「公開」や「承認制」にするなら、先に `/admin/site` の「利用規約とプライバシーポリシー」で雛形を挿入し、運営者の名前と連絡先を入れて公開しておくことをおすすめします。

## 運用 (バックアップと復旧)

[docs/operations.md](docs/operations.md) にまとめています: D1 の Time Travel (ブックマークの記録と復元、保持期間は Workers Paid で 30 日 / Free で 7 日)、`wrangler d1 export` による定期エクスポート、R2 のバックアップの選択肢、ブログのエクスポート API、KV・Queues・secrets の作り直し、migration を適用する前の手順、障害時のチェックリスト、アクセス解析 (Cloudflare Web Analytics)。

## AI エージェント (MCP) をつなぐ

`/mcp` は MCP サーバー (Streamable HTTP、ステートレス) です。認可は OAuth 2.1 (動的クライアント登録 + PKCE) で、
ブラウザでログインして同意画面 (`/dashboard/agents/consent`) から許可する操作と対象ブログを選びます。
接続の一覧と解除はダッシュボードの「接続中のエージェント」(`/dashboard/agents`) にあります。

Claude Code から:

```sh
claude mcp add --transport http m-ai-blog https://blog.example.com/mcp   # ローカルなら http://localhost:3000/mcp
# Claude Code で /mcp → m-ai-blog → Authenticate。ブラウザで同意すると接続されます
```

- 主なツール: `list_blogs` `list_posts` `get_post` `create_draft` `update_draft` `suggest_edits` `render_preview` `request_upload_url` / `finalize_asset` `request_review` `publish` `deliver_now`。
  プラグインのツール: `translate_post` (i18n)、`list_remote_grants` `get_remote_post` `update_remote_draft` (activitypub)。
- スコープ: `posts:read` (必須) / `drafts:write` / `assets:write` / `review:request` / `posts:publish` / `posts:expedite`。
  `posts:publish` は同意画面で既定オフです。さらにブログ設定の「エージェント公開ポリシー」(既定オフ、1 日の上限、許可トピック、猶予時間) を満たしたときだけ、承認なしで公開できます。
  ほかのサーバーと RSS への配信は必ず猶予時間 (ポリシーとインスタンスの長いほう) のあとです。サイトへの公開は、ブログ設定「エージェントが公開した記事をサイトに出すタイミング」が既定の「猶予時間のあと」なら配信と同時、「すぐ」なら即時です。
- `deliver_now` (`posts:expedite`、同意画面で既定オフ): サイトに公開済みで配信待ちの記事を、猶予を待たずに配信します。インスタンス設定とブログ設定の「配信の前倒し」(どちらも既定オフ) と、有効なエージェント公開ポリシーが必要です。
  1 回目の呼び出しは配信せず、記事タイトル・公開リビジョン番号・配信先のサーバー数と `confirm_token` を返します。2 回目は `confirm_token` を付けて 30 秒〜10 分の間に呼びます (それ以外は `too_soon` / `expired` / `revision_changed` / `used` で拒否)。
  1 日の上限は公開と共通で、成功するとブログのオーナー・管理者・編集者に通知が届きます。サイトにまだ公開されていない記事には使えません (`not_published`)。
- 承認 (approve) と修正提案の採用・却下は Web のセッションからしかできません。
- **レート制限** (AI による大量投稿の防止。Web 画面で人が行う操作は対象外):
  - 接続 (ユーザー + エージェント) ごとに 1 分あたり、ツール呼び出し 60 回・書き込み系ツール 10 回。Workers の Rate Limiting バインディング (`wrangler.jsonc` の `ratelimits`: `MCP_CALL_LIMITER` / `MCP_WRITE_LIMITER`) を使い、無いときは KV の 1 分の固定窓で数えます。
  - ユーザーごと (すべてのエージェントの合計) に直近 24 時間あたり、下書きの新規作成 20・レビュー依頼 30・エージェント公開 (配信の前倒しを含む) 5・画像アップロード 100・Zenn 取り込み 50 記事 (既定値)。インスタンス管理者がサイト設定 (`/admin/site`) で変えられ、0 はその操作をエージェントに禁止します。ブログの管理者はブログ設定の「エージェント」で、そのブログでの値をより厳しくできます (緩めることはできません)。
  - 超えると、ツールは `{"error":"rate_limited","retry_after":秒,"details":{"limit":"burst_calls|burst_writes|daily","kind":…,"scope":"connection|user|blog","max":…}}` を返します (ツール呼び出し以外の MCP リクエストと REST API は HTTP 429 + `Retry-After`)。超過は監査ログ (`agent.rate_limited`) に残ります。
  - 今日の使用量と上限は「接続中のエージェント」(`/dashboard/agents`) で確認できます。
- OAuth のクライアント・グラント・トークンは KV の `OAUTH_KV` に保存されます。
- `/preview/:token` は未公開リビジョンの署名付き一時 URL です (ログイン不要、noindex)。

実際の MCP クライアントで一通り確かめるスモークテスト (起動中のローカル worker に対して実行。サインアップできる状態の DB が必要です):

```sh
node packages/server/scripts/mcp-smoke.ts http://localhost:3000
```

## 翻訳 (i18n プラグイン)

- 記事ごとに言語 (BCP 47 の言語タグ) を持ち、同じ記事の各言語のバージョンを翻訳グループで束ねます。翻訳バージョンも通常の記事なので、リビジョンと承認フローはそのまま使えます。
- 記事の「翻訳」タブで、記事の言語を設定し、「翻訳バージョンを作成」で元記事の本文を複製した下書きを作ります (slug は `<元の slug>-<言語>`)。
- 公開ページ: 翻訳バージョンは `/@handle/<元の slug>?lang=<言語>` で表示し、言語の切り替えリンクと `<link rel="alternate" hreflang>` (`x-default` は元記事) を出します。
- MCP: `translate_post(post_id, locale)` が翻訳の下書きを作り (既にあればそれを返し)、元の本文を返します。翻訳そのものはエージェントが行い、`update_draft` で本文を書きます。
- 使える言語と既定の言語は `/admin/plugins` で設定します。サイトの UI 文言は日本語のみです (文言の差し込み口として `plugin-sdk` に `messages` / `createTranslator` があります)。

## モデレーション (ブロックと通報)

- **ユーザーのブロック** (マイページの「ブロック」、フォロワーやタイムラインの「ブロック」ボタン): `@user@host`、アカウントの URL、ホスト名 (`example.com`、サブドメインを含む) を指定します。ブロックした相手は自分のブログをフォローできなくなり (今のフォロワーは `Reject` を送って外します)、自分もフォローをやめ、タイムラインに表示されなくなります。対象は自分の個人ブログとタイムラインです。Org のブログは、マイページの「リモートからのフォローの設定」のブロックリストを使います (保存すると一致する今のフォロワーも外します)。
- **通報**: 記事ページの「通報する」、マイページのタイムラインとフォロワーの「通報する」から、理由 (スパム、嫌がらせ、違法、不快な内容、なりすまし、その他) と内容を送ります。ログイン中の Web セッションだけが送れ、同じ相手への未対応の通報は 1 件にまとめ、1 人 1 時間 5 件・24 時間 20 件までです。管理者に通知が届きます。
- **管理者** (`/admin/moderation`): 通報の一覧と対応 (対応済み、却下、記事を非公開にする、ユーザーを停止、サーバーをブロック)。同じ対象への未対応の通報はまとめて閉じます。サーバーのブロック (suspend) は、そのサーバーからのアクティビティを Fedify の検証より前に 403 で断り (署名の keyId と activity の actor で判定するので、相手の鍵を取りに行きません)、配信先からも外し、フォロワーとフォローを解除します。プラグイン設定の「ブロックするホスト」も同じ扱いです。
- **「ユーザーを停止」と退会の違い**: 停止はログインと操作を止めるだけで、アカウント・ブログ・記事はそのまま残り、管理者が `/admin/users` で戻せます (公開中の記事を下げたいときは「記事を非公開にする」を併用します)。退会は本人の操作でアカウントとブログを消し、取り消せません。退会すると本人のブロックは消え、本人が出した通報は通報者と自由記述を消して残り、消えたブログへの通報は内容のスナップショットを消して自動で閉じます。
- 書き込みの API は Web セッションに加えて同一オリジンを確かめます (`Origin` / `Sec-Fetch-Site`)。migration `0015_moderation` が必要です。

## Zenn からの取り込み (zenn-import プラグイン)

ブログのダッシュボードの「Zenn から取り込む」(`/dashboard/blogs/<blogId>/import`) から使います。

- **取り込み元** (どれも同じ中間形式に変換して、同じ処理で取り込みます)
  - GitHub リポジトリ: Zenn の GitHub 連携 (zenn-cli 形式) の公開リポジトリの URL とブランチ。`codeload.github.com` の zip を取得し、`articles/*.md` (frontmatter: title / emoji / type / topics / published / published_at) と `images/` を読みます。
  - zip アップロード: 同じ形式のリポジトリの zip (既定で 50 MB・5000 ファイルまで。パストラバーサルや展開後のサイズも検査します)。
  - Zenn のユーザー名: Zenn の非公式 API (`zenn.dev/api/articles`) で公開記事の一覧と本文 HTML を取得し、Zenn 記法 (`:::message`、`:::details`、ファイル名・diff 付きコードブロック、KaTeX、埋め込み、脚注、画像の幅) に戻した Markdown にします。戻せない要素は HTML のまま残さず、リンクかテキストにして警告を出します。**自分の記事であることの確認が必須**で、確認したことは監査ログに残ります。API が使えないときは GitHub 方式に切り替えてください。
  - Markdown ファイル: `articles/*.md` を 1 件 (ファイル名がスラッグ)。
- **プレビュー**: タイトル・公開/下書き・公開日・トピック・画像の数・変換の警告を一覧し、取り込む記事を選びます。本 (`books/`) は未対応で、プレビューにそう表示します。
- **スラッグ**: Zenn のスラッグを使います。同じスラッグが既にあるとき (予約語・重複も) は上書きせず、既定でスキップ。別のスラッグ (候補は `<slug>-zenn`) を指定して取り込めます。
- **対応づけ**: title、topics (先頭 5 個)、`published_at` は元の公開日として表示日に使い、`published: false` は下書き、emoji と type (tech / idea) は記事のメタデータ (frontmatter の `emoji` / `type`。公開ページでは emoji をタイトルの上に表示) に入ります。
- **画像**: `/images/...` と Zenn の画像 CDN (`static.zenn.studio` など) の画像は R2 にコピーして本文を書き換えます。失敗した画像は元の URL のまま残し、警告を出します。
- **公開済みの記事**: 既定で「承認待ち」で作ります (「下書き」も選べます)。承認は人間が Web から (取り込み画面でまとめて承認できます)。承認しても**既定ではほかのサーバー (ActivityPub) と RSS に配信しません** (配信状態は「配信しない」= withheld。あとで記事一覧の「配信する」で配信できます)。承認時に「配信する」か「RSS には載せる」(ほかのサーバーには配信しない) を選べます。
- **canonical**: 記事ごと・まとめて、Zenn の元記事 (zenn.dev の URL、既定) かこのブログかを選びます。元記事を canonical にした記事は、公開ページに元の掲載先へのリンクを出します。GitHub / zip / Markdown では Zenn のユーザー名を入れたときだけ元記事の URL がわかります。
- **制限**: 取り込みは 1 人 1 件ずつ、1 回 500 記事まで。大きな取り込みはキューで数件ずつ進み、画面に進み具合を表示します。
- **MCP**: `import_zenn` (スコープ `drafts:write` + `assets:write`) でプレビューと取り込み (下書き・承認待ちまで) ができます。承認はできません。
- 設定 (`/admin/plugins`): 最大記事数、zip の上限、1 回のジョブで処理する記事数、canonical の既定、ユーザー名方式の可否。

## 系統図 (kumihimo プラグイン)

`/admin/plugins` で「kumihimo 系統図」を有効にすると、記事の `kumihimo (または `khm) のコードブロックが、[kumihimo](https://kumihimo.love-rox.cc) の書式で書いた AV 機器の系統図 (SVG) になります。

- 図は記事を保存したときに描き、ライト用とダーク用の 2 枚を持って表示モードに合わせて切り替えます (ソースで `diagram { theme: … }` を指定した図は 1 枚)。横に長い図は横スクロールします。
- 配線の誤り (信号の種類の食い違いなど) は、保存したときの警告に出ます。図は警告があっても描きます。
- 1 記事で描く図は 20 個、合計 10 万文字までです (超えた分はコードのまま表示し、警告を出します)。
- 2 万文字を超えるブロックと、`use` で別ファイルを読み込む書き方は使えません (前者はコードのまま表示します)。
- ActivityPub で配信する本文では、図の代わりに記事へのリンクを置きます。
- ダッシュボードのエディタのプレビューでも、書きながら図を描きます (プラグインが有効なときだけ。描画のコードは kumihimo のブロックがあるときに初めて読み込みます)。
- 図の SVG は、描画したあとに SVG 専用の許可リスト (図形と表示用の属性だけ、スクリプト・スタイル・リンク・外部参照なし) で通してから記事に入れます。

## プラグインの書き方

ネイティブプラグインはビルド時に組み込みます。`plugins/<name>` にパッケージを作り、`apps/web/mai.config.ts` に並べます。
有効 / 無効と設定はインスタンス管理者が `/admin/plugins` で切り替えます。
コードブロックを図などに描くときは `fences: [{ langs: ['mylang'], render: async (code, ctx) => '<svg …>' }]` を使います (`ctx.warn` で保存時の警告を出せます。出力は SVG 専用の許可リストで通してから記事に入ります。例: `plugins/kumihimo`)。

```ts
// plugins/hello/src/index.ts
import { definePlugin } from '@m-ai-blog/plugin-sdk';
import { Hono } from 'hono';
import { z } from 'zod';

export const hello = definePlugin({
  name: 'hello',
  version: '0.1.0',
  title: 'Hello',
  defaultEnabled: true,
  settingsSchema: z.object({
    greeting: z.string().max(40).default('こんにちは').meta({ title: 'あいさつ' }),
  }),
  migrations: [{ id: '0001_init', statements: ['CREATE TABLE hello_log (post_id TEXT NOT NULL)'] }],
  hooks: {
    // 公開のあと (失敗しても公開は取り消されない)
    'post:afterPublish': async ({ post }, ctx) => {
      await ctx.db.run('INSERT INTO hello_log (post_id) VALUES (?)', [post.id]);
    },
    // 公開の前のゲート (拒否すると公開予約のまま止まる)
    'post:beforePublish': async ({ revision }) =>
      revision.title.includes('WIP') ? { allow: false, reason: 'wip_title' } : undefined,
  },
  // /api/plugins/hello/* は常にこのプラグインに届く
  routes: {
    app: (ctx) =>
      new Hono().get('/api/plugins/hello/greeting', async (c) =>
        c.json({ greeting: (await ctx.settings()).greeting }),
      ),
  },
  mcpTools: [
    {
      name: 'hello',
      description: 'Says hello',
      requiredScope: 'posts:read',
      inputSchema: z.object({ name: z.string() }),
      handler: async (input: { name: string }) => ({ message: `hello, ${input.name}` }),
    },
  ],
  messages: { ja: { 'hello.title': 'あいさつ' }, en: { 'hello.title': 'Greeting' } },
});
```

```ts
// apps/web/mai.config.ts
import { defineConfig } from '@m-ai-blog/plugin-sdk';
import { activityPub } from '@m-ai-blog/plugin-activitypub';
import { i18n } from '@m-ai-blog/plugin-i18n';
import { hello } from '@m-ai-blog/plugin-hello';

export default defineConfig({ plugins: [activityPub, i18n, hello] });
```

ほかに `markdown` (markdown-it プラグイン)、`adminPanels`、`jobs` (Queue 経由の遅延実行)、`queue` (専用 Queue)、`ports` (連合や翻訳など、コアが使うポートの実装) を定義できます。型は `packages/plugin-sdk/src/types.ts` を見てください。

## テーマの作り方

テーマは「デザイントークン + CSS」で、JavaScript は含みません。`theme.json` (必須)、`theme.css` (任意)、`assets/` (任意) を zip にまとめ、`/admin/site` からインポートします。適用前にプレビューできます。

```json
{
  "id": "sakura",
  "name": "Sakura",
  "version": "1.0.0",
  "author": "you",
  "license": "MIT",
  "description": "桜色のアクセント",
  "scheme": "auto",
  "tokens": {
    "color": {
      "light": { "bg": "#fffafb", "text": "#2b2d31", "accent": "#d6336c", "link": "#b02a5b" },
      "dark": { "bg": "#1d1a1c", "text": "#e6e1e3", "accent": "#f783ac", "link": "#faa2c1" }
    },
    "font": { "heading": "\"Sakura Sans\", system-ui, sans-serif" },
    "radius": { "md": "10px" },
    "contentWidth": "44rem"
  },
  "layout": { "list": "cards", "header": "centered" },
  "assets": [
    {
      "path": "assets/sakura-sans.woff2",
      "type": "font",
      "font": { "family": "Sakura Sans", "weight": "400 700" }
    }
  ]
}
```

- `contentWidth`: 本文の幅 (既定 `46rem`)。画面幅 1024px 以上では 1.1 倍に広げて表示します。
- 色のトークン: `bg` `surface` `text` `textMuted` `heading` `border` `accent` `accentText` `link` `linkHover` `codeBg` (省略した値は既定テーマの値)。
- `layout.list`: `list` / `cards` / `magazine`、`layout.header`: `simple` / `centered`、`scheme`: `auto` / `light-only` / `dark-only`。
- トークンは CSS カスタムプロパティ (`--mb-color-bg` など) として出力されます。`theme.css` は `@layer theme` に閉じ込められ、外部 URL は使えません (宣言したアセットだけ参照できます)。

## OGP 画像 (記事ごと)

記事ページとブログのトップに、記事ごとの OGP 画像 (1200×630、デザイン B「標識」: 上下の墨色帯、縦バーとタイトル、絵文字、トピック) を出します。生成は専用の Worker `apps/ogp` (satori standalone + `layout.wasm`、`@resvg/resvg-wasm`) が行い、本体は service binding `OGP` で呼ぶだけです (本体のバンドルに satori / resvg を入れないため)。

- **URL**: 記事は `og:image` = `/og/<postId>.png?v=<revisionId>`、ブログは `/og/blog/<blogId>.png?v=<内容のハッシュ>` (ブログ名と説明の派生デザイン)。`twitter:card` は `summary_large_image`。古い `v` は現在の版へ 302 します。
- **キャッシュ**: R2 (`m-ai-blog-ogp-assets` バケット、本体の MEDIA とは別) の `ogp/<postId>/<revisionId>-<designVersion>-<theme>.png` に保存し、本体の `/og/*` は Cache API を前段に置きます (エッジ 1 日の `s-maxage`、ブラウザ・クローラーは `max-age` 10 分)。キャッシュを返す前に記事がまだ公開中で公開リビジョンが `v` と一致するかを確認し、一致しなければ返しません (非公開・削除済みは 404)。記事の公開・再公開 (`post:afterPublish` / `post:afterUpdate`) で生成を依頼し (OGP Worker は 202 を返して `waitUntil` で描画)、未生成ならリクエスト時に生成します。非公開化・削除 (`post:afterDelete`) でその記事の画像を R2 から消し、Cache API のエントリ (内部キーと、正規オリジン上の `v` 付き・なしの URL) も削除します (Cache API はデータセンターごとなので、ほかの拠点は上の公開リビジョンの確認で防ぎます)。レイアウトを変えたら `apps/ogp/src/protocol.ts` の `DESIGN_VERSION` を上げます。
- **配色**: サイトのテーマが dark-only (組み込みの Night など) なら night 配色、それ以外は light 配色。
- **フォールバック**: `OGP` バインディングが無い・OGP Worker が応答しない・アセットが無いときは、従来のサイト共通 OGP 画像 (`/admin/site` の OGP 画像、未設定なら `/brand/ogp.png`) を使います (バインディングが無ければページはサイト共通の `og:image` のまま、ある場合は `/og/*` がサイト共通画像へ 302)。
- **CPU 時間**: 1 枚の描画に数十〜数百 ms、isolate で最初の 1 枚はフォント (約 5.5 MB) の読み込みと解析が加わります。Workers Free の 10 ms には収まらないので **Workers Paid プランが前提**です (`apps/ogp/wrangler.jsonc` の `limits.cpu_ms` は 10 秒)。

### フォントと絵文字 (R2 に置く)

フォントと Twemoji は Worker に同梱せず、R2 の `fonts/`・`emoji/` に置いて初回に読み込み、isolate のメモリにキャッシュします。リクエスト時に Google Fonts などの外部には問い合わせません。

```sh
apps/ogp/scripts/build-fonts.sh      # Noto Sans JP 500/700 のサブセットと Barlow Condensed 500/600/700 (要 curl, python3, uv)
apps/ogp/scripts/build-emoji.sh      # Twemoji の SVG (jdecked/twemoji v17.0.3)
node apps/ogp/scripts/upload-assets.mjs --local --persist-to apps/web/.wrangler/state   # ローカル (下の MAI_OGP=1 の場合)
node apps/ogp/scripts/upload-assets.mjs --remote                                         # 本番のバケット
```

- 取得元は google/fonts と jdecked/twemoji の特定コミット / タグに固定し、SHA-256 を検証します。出力は `apps/ogp/assets-dist/` (git 管理外)。
- 日本語 (Noto Sans JP) は全量 (1 ウェイト 5 MB 超) ではなく、`apps/ogp/scripts/charset.py` の文字集合でサブセット化します (fontTools: `uv run --with fonttools pyftsubset`)。範囲は ASCII・Latin-1・記号類・かな・CJK 記号・全角/半角形・**JIS X 0208 の全文字 (第 1・第 2 水準) と NEC/IBM 拡張 (cp932)**・JIS X 0208 に無い常用漢字 (𠮟 剝 塡 頰) で約 11,300 字、1 ウェイト約 2.6 MB。`--wide` で JIS X 0213 (第 3・第 4 水準) も加えます。
- サブセット外の文字: 描画前にフォントの cmap で確認し、どのフォントにも無い文字は豆腐 (□) ではなく〓 (ゲタ) に置き換えます。絵文字は Twemoji の画像で描き、SVG が無い絵文字は省きます。
- 英字だけのタイトルは Barlow Condensed、それ以外は Noto Sans JP 700 (ブログの説明は 500)。日本語は `Intl.Segmenter` の単語に助詞・送り仮名・句読点をつないだ文節の中を WORD JOINER (U+2060) で結び、文節の切れ目で改行します。3 行を超えるタイトルは … で省略します。

### ローカル開発

本体の `pnpm dev` (vite + `@cloudflare/vite-plugin`) に、OGP Worker を auxiliary Worker として同じ dev セッションで動かせます。

```sh
MAI_OGP=1 pnpm dev    # apps/web/waku.config.ts が auxiliaryWorkers: [{ configPath: '../ogp/wrangler.jsonc' }] を足す
```

このとき R2 の状態は `apps/web/.wrangler/state` にあるので、アセットは `--persist-to apps/web/.wrangler/state` でアップロードします。`MAI_OGP` なしの `pnpm dev` ではバインディングが未接続になり、サイト共通の OGP 画像にフォールバックします。vite を使わず wrangler で動かす構成なら、`wrangler dev -c <本体の wrangler 設定> -c apps/ogp/wrangler.jsonc` のように設定を 2 つ渡すと、2 つ目が auxiliary Worker として service binding から呼べます。OGP Worker だけを試すときは `pnpm --filter @m-ai-blog/ogp dev` (ポート 8788、R2 は `apps/ogp/.wrangler/state` なのでアセットは `--persist-to` なしの `--local` でアップロード) に `POST /render` を送ります。

### デプロイ

1. R2 バケット `m-ai-blog-ogp-assets` を作り、アセットを `--remote` でアップロードする。
2. `pnpm --filter @m-ai-blog/ogp deploy` (公開ルートなし: `workers_dev: false`。本体からの service binding 専用)。
3. 本体の `apps/web/wrangler.jsonc` の `services` (`{ "binding": "OGP", "service": "m-ai-blog-ogp" }`) を、本番なら `env.production` にも足して本体をデプロイする。

## バージョン

mAIblog は [Semantic Versioning](https://semver.org/lang/ja/) でバージョンを付けます。製品のバージョンは 1 つで、ルートの `package.json` と `apps/*`・`packages/*` が同じ値を持ち、`packages/core` の `MAIBLOG_VERSION` がそれと一致することをテストで確かめています (プラグインは各自のバージョン)。サイトのフッター、紹介サイトのフッター、NodeInfo に表示されます。1.0.0 までは minor の更新でも互換性のない変更が入ることがあります。変更の記録は [CHANGELOG.md](CHANGELOG.md)。

リリースの手順:

1. ルートと `apps/*`・`packages/*` の `package.json`、`packages/core/src/version.ts` のバージョンを上げる
2. [CHANGELOG.md](CHANGELOG.md) に変更を書く
3. コミットして `git tag vX.Y.Z` を付ける

## メモ

- `@cloudflare/vite-plugin` は v1 系 (1.72.x) に固定しています。v2 は `cloudflare.config.ts` と `cf` CLI 前提で、Waku 1.0.0-rc.6 の Cloudflare アダプタ (wrangler 設定を前提にした build) と組み合わせられないためです。
- `waku` と `react` はバージョンを完全に固定しています (design.md §1.1)。
- `agents` は pnpm の `minimumReleaseAge` を満たす 0.36.0 に固定しています。`@modelcontextprotocol/server` / `client` はその peer に合わせて 2.4.0 です。
- `@cloudflare/workers-oauth-provider` と `agents/mcp/server` はトップレベルで `cloudflare:workers` を読むため、サーバー側では動的 import しています (Waku の SSG が Node で動くため)。テストでは `packages/server/test-shims/cloudflare-workers.ts` に差し替えています。
- ローカルの 2 インスタンスで連合・掲載・委任編集を試す手順は [docs/federation-dev.md](docs/federation-dev.md)。

## ライセンス

[MIT](LICENSE)。同梱のフォント Barlow Condensed (`apps/web/public/fonts`) は SIL Open Font License 1.1 です ([OFL-BarlowCondensed.txt](apps/web/public/fonts/OFL-BarlowCondensed.txt)、[docs/brand](docs/brand/README.md))。

OGP 画像 (`apps/ogp`) が R2 から読むフォントは Noto Sans JP と Barlow Condensed で、どちらも SIL Open Font License 1.1 です ([apps/ogp/fonts](apps/ogp/fonts))。絵文字は [Twemoji](https://github.com/jdecked/twemoji) (© Twitter, Inc and other contributors、グラフィックは [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)) を使っています。OGP Worker を使うインスタンスでは、サイトのフッターにも Twemoji のクレジットを表示します。
