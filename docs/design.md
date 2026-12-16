# m-ai-blog 設計検討 (v0.1 / 2026-12-14)

Zenn ライクな個人・小規模チーム向けブログ基盤。AI と推敲し、MCP で投稿でき、プラグインで拡張でき、同じソフトのブログ同士でフォローできる。

> 調査は 4 つのエージェントで分担した (Vite+/Void、Cloudflare/MCP、連合/プラグイン、Zenn/承認フロー)。バージョンや API は実装前に公式 docs で再確認すること。

## 1. 技術スタック

| 層 | 採用案 | 理由 |
|---|---|---|
| ツールチェーン | **Vite+ 1.0** (`vp`) のモノレポ | MIT。Vite 8、Vitest、Oxlint/Oxfmt、tsdown、`vp run` が 1 つの設定で揃う |
| Worker の入口 | **Hono** + `@cloudflare/vite-plugin` | API、/mcp、/.well-known、AP inbox、OAuth を受け持つ。Vercel にも載る |
| SSR と管理画面 | **Waku 1.0-rc**(**採用決定** 2026-12-14、rc の間の追従コストは許容する。§1.1)/ React Router v8(撤退時の移行先) | Waku は公式 Cloudflare アダプタ + `@cloudflare/vite-plugin` で workerd 上で開発でき、Vite 8 前提 |
| DB | **D1**(単一 DB、全表に `blog_id`) | 個人〜小規模なら DB を分ける必要はない |
| メディア | **R2** + Images binding | 署名付き PUT / 自前の `/upload/:token` |
| 非同期処理 | **Queues**(配信 fan-out)、**Workflows**(承認待ち → 公開) | `step.waitForEvent` で人間の Approve を待てる |
| 認証(Web) | **Better Auth**(D1 ネイティブ) | GitHub/Google ログイン、Passkey |
| 認証(MCP) | **workers-oauth-provider**(OAuth 2.1 + DCR) | ユーザーが同意画面でエージェントにスコープを渡す |
| MCP | Agents SDK の **`createMcpHandler`**(ステートレス、Streamable HTTP) | `McpAgent` は非推奨。DO は不要 |
| 連合 | **Fedify**(`@fedify/hono` + `@fedify/cfworkers`) | 同じソフト同士も ActivityPub でつなぐ。Mastodon からもフォローできる |
| Markdown | markdown-it + Zenn 互換プラグイン(zenn-markdown-html は MIT)、Shiki は fine-grained + JS 正規表現エンジン | WASM の制約を避ける。HTML への変換は保存時に 1 回だけ |

### 1.1 Waku 採用時の方針
- 最新は `1.0.0-rc.6`(2026-12-07)。rc 版でも各リリースに破壊的変更があるので、**`waku` と `react` のバージョンを完全に固定**し、リリースノートを読んでから上げる。
- **Waku を薄く使う**: `src/waku.server.tsx` のアダプタの `middlewareFns` で、`/api`・`/mcp`・`/.well-known`・`/inbox`・`/oauth` を別の Hono アプリ(`packages/server`)に振り分ける。それ以外のパスだけ `next()` で Waku に渡す。Waku を外すときは、入口を付け替えるだけで済む。
- **セッション cookie の発行・検証は Hono 側で行う**。Waku に cookie の書き込み API がないため、RSC 側は読むだけにする。
- 管理画面は Server Actions に頼りすぎず、Hono の API を叩く(MCP と同じドメイン層を使える)。
- Queues・cron は `adapter(router, { handlers: { queue, scheduled } })` で同じ Worker に載せる。**Durable Objects は Waku の Worker には定義できない**ので、必要になったら `workers/realtime` を別 Worker にして service binding で呼ぶ。
- Vite+ との関係: Waku は独自の CLI(`waku dev/build`)と `waku.config.ts` を使うので、`vp dev/build` は使えない見込み。**`vp run`(タスク実行)・`vp check`・`vp test`・`vp pack` はモノレポ全体で使い、apps/web のビルドだけを `waku build` に任せる**。

### ポータビリティ方針
`packages/core` では `cloudflare:workers` を直接 import しない。`Database` / `BlobStore` / `Queue` / `KV` のポートを定義し、`adapters/cloudflare` で実装する。Void は Cloudflare Workers 上で動くので、CF アダプタのまま載る。Vercel は `adapters/node-postgres`(Drizzle で SQLite と Postgres の両方に対応)を後から足す。**ORM は Drizzle**(D1 と Postgres の両方に対応)。

## 2. モノレポ構成

```
apps/
  web/                 # Waku(公開ページ、管理画面、マイページ)。waku.server.tsx でパスを packages/server に振り分ける
packages/
  server/              # Hono: /api, /mcp, /oauth, /.well-known, /inbox(Fedify)。Waku に依存しない
  core/                # ドメイン: Blog, Post, Revision, Approval, Follow。ポートの定義
  db/                  # Drizzle のスキーマとマイグレーション
  markdown/            # Zenn 互換レンダラ(サーバー、ブラウザのプレビュー共通)
  mcp/                 # MCP ツール定義(core を呼ぶだけ)
  plugin-sdk/          # definePlugin、フックの型
  adapters/cloudflare/ # D1, R2, Queues, Workflows, KV
plugins/
  activitypub/         # Fedify。コア同梱(既定で有効)
  i18n/                # 翻訳リビジョン、hreflang、ルーティング
  ogp-image/ ...
```

## 3. ドメインモデル(D1)

- **配布モデル: サーバーごとにインストールする**(1 デプロイ = 1 インスタンス = 1 ドメイン)。各インスタンスに複数のユーザーと Org を置ける。
- `instance_settings`(登録方式: 招待制 / 承認制 / 公開)、`users`(インスタンスでのロール: admin / member)
- `actors`(`kind`=user|org, `handle`)← ユーザーと Org は同じ「公開主体」として扱い、どちらも `@handle@host` を持つ
- `orgs` / `org_members`(role: owner / admin / editor / author)
- `posts.owner_actor_id` はユーザーか Org のいずれか。Org の記事には `author_user_id` を別に持つ
- `posts`(`blog_id`, `slug`, `status`, `head_revision_id`, `published_revision_id`)
- `revisions`(追記のみ: `parent_id`, `author_kind`=human|agent, `agent_client_id`, `body_md`, `frontmatter_json`, `content_hash`, `html`)
- `suggestions`(AI の提案: revision の範囲、置換テキスト、状態 open / accepted / rejected)
- `approvals`(`revision_id`, `approved_by`, `approved_at`)← **承認はリビジョンに紐づける**。`approved_by` は承認したアカウントが削除されると NULL
- `assets`(R2 のキー、MIME、サイズ、`blog_id`)
- `follows`(`follower_user_id` → `local_blog_id` | `remote_actor_id`)、`remote_actors`、`inbox_items`(マイページのタイムライン)
- `audit_log`(actor、操作、リビジョンのハッシュ)
- `agent_policies`(ブログごとの自動公開ポリシー)
- `user_blocks` / `domain_blocks` / `reports`(ブロックと通報。§7.6)
- `post_reactions` / `blog_reaction_settings` / `reaction_rate_windows`(記事への絵文字リアクション、ブログごとの切り替え、追加数のカウンタ。§7.7)

## 4. 投稿の状態遷移

```
draft ──request_review──▶ awaiting_approval ──approve(rev)──▶ published (サイトに即公開)
  ▲                              │                    │            │
  └── 本文更新で承認が無効になる ──┘        publishAt 指定 ─▶ scheduled ──(その時刻)──▶ published
                                                       cancel ──▶ draft

配信 (posts.federation_state、published になった時点から):
  pending ──(猶予 N 分: post.federate ジョブ)──▶ delivered   (Create を 1 回だけ配る)
     │  ▲
     │  └── 配信する (deliver-now)
     └── 配信を取り消す ──▶ withheld (サイトには残る)
  pending / withheld のまま非公開に戻す ──▶ null (Delete は送らない)
```

- **人間の Approve は Web セッション(Passkey)でのみ受け付ける。MCP のトークンでは呼べない。**
- `approve` は特定の `revision_id` を承認する。承認後に head が変われば承認は無効になる(承認した内容と公開される内容のずれを防ぐ)。
- **猶予は「配信までの待ち時間」**(2026-12-15 変更)。サイト上の公開は取り消せる(非公開に戻せる)が、ほかのサーバー (ActivityPub) と RSS への配信は取り返せない。そこで承認したらサイトにはすぐ公開し(公開日時の指定があればその時刻、`executePublish` を直接呼ぶのでキューは通らない)、配信だけを猶予のあとに行う。
- 記事は `federation_state`(`pending` / `delivered` / `withheld`、未公開は null)と `federation_due_at`(= サイト公開時刻 + 猶予)を持つ。初めてのサイト公開で `pending` になり、遅延ジョブ `post.federate`(Queues の `delaySeconds`、12 時間を超える待ちは再投入)が due 時点の公開リビジョンで `post:federate` フックを 1 回だけ発火する。猶予 0 ならサイト公開と同時に配信する。
- 猶予中に更新して承認した場合は、サイトだけが新しいリビジョンに切り替わる(`post:afterUpdate` は発火するが、ActivityPub プラグインは配信済みの記事にしか `Update` を出さない)。配信は due の時点の最新リビジョンの `Create` 1 回にまとまる。due は最初の公開時刻から動かさない。
- 配信前の記事は ActivityPub の outbox・プロフィールの記事一覧・記事 URL の JSON-LD(content negotiation と `/ap/articles/:id`)・RSS / Atom に出さない(先に取得されると配信の取り消しが意味を失うため)。サイトの HTML ページとブログ一覧には即時に出す。マイグレーション前に公開済みの記事は `delivered` として扱う。
- `/sitemap.xml` もフィードと同じく `delivered` の記事だけを載せる(猶予中に載せるとクローラーに先に取得され、非公開に戻しても検索結果に残るため。`withheld` も載せない)。ほかにサイトのトップと、配信済みの記事があるブログのトップ。`lastmod` は公開リビジョンの `published_at`。翻訳は記事ページと同じ URL 規則(元記事が公開中なら `/@handle/<元記事の slug>?lang=<locale>`)で載せ、同じグループのうち sitemap に載る版どうしを `hreflang` の alternates(と元記事の `x-default`)で結ぶ。N+1 を避けるため、i18n は `TranslationPort.listGroups`、取り込み記事の正規 URL は `PostMetaPort.externalCanonicalPostIds`(どちらも任意のメソッド)で一括に受け取り、正規 URL がほかのサイトにある記事は載せない。5 万 URL を超えたら `?page=N` の sitemap index に分ける(記事は id 順で安定したページ分け)。`/robots.txt` は `/dashboard` `/admin` `/preview` `/api` `/mcp` `/oauth` を Disallow する。インスタンス全体を noindex にする設定はまだ無い。
- 猶予中の操作(Web セッションと approve 権限、MCP からは不可):
  - **今すぐ配信**(`POST /api/posts/:id/deliver-now`、旧「今すぐ公開」を置き換え): `scheduled` なら承認が有効なときだけサイトに公開し(初公開なら配信も同時)、`pending` / `withheld` の配信を今すぐ行う。監査ログは `post.deliver_now`(人間の分はエージェントの日次上限に数えない)。
  - **配信を取り消す**(`POST /api/posts/:id/withhold-delivery`): `pending` → `withheld`。サイトには残す。「配信する」(= deliver-now)で再開できる。監査ログは `post.withhold_delivery`。
  - **非公開に戻す**(既存の `unpublish`): 配信前なら `Delete` を送らない(`post:afterDelete` の `delivered: false`)。配信済みの記事は従来どおり `Delete` を送る。
- 猶予はインスタンス設定 `publishGraceMinutes`(0〜10080 分、管理画面のサイト設定)。エージェント公開はブログのポリシーの猶予とこの値の長いほう。
- エージェント公開(§5 `publish`)のサイト公開のタイミングはブログ設定 `agentSitePublish`: `after_grace`(既定。サイト公開も猶予のあと。その時点で配信も due になり、猶予を重ねない)/ `immediate`(サイトは即公開、配信は猶予のあと)。委任先の公開(§7.3)は `after_grace` と同じ扱い。
- `PUBLISH_MODE=immediate`(人間の承認の直後にサイト公開と配信を両方行う)はローカル開発専用で、`apps/web/.dev.vars` にだけ書く。
- 実装は Workflows ではなく Queue(`JOBS`)の遅延メッセージ: 承認 → `executePublish`(または `post.publish` ジョブ)→ `post:afterPublish` → `post.federate` ジョブ → `post:federate` フック(AP の `Create` など)。`post:beforePublish` ゲートに止められたら `scheduled` のまま 5 分後に再試行する。

### 4.3 トピックページとサイト内検索 (2026-12-16 追加)
- **出すもの**: 配信済み (`federation_state = delivered`)・未削除・公開リビジョンありの記事だけ。下書き、承認待ち、猶予中 (`pending`)、配信を取り消した記事 (`withheld`)、非公開に戻した記事、削除済み、プレビューは出さない。sitemap・フィードと同じ「発見される面」として扱い、猶予中に検索やトピック一覧から見つかって取り消しが意味を失うのを避ける (ブログのトップと記事ページは従来どおり即時)。
- **読み取りモデル**: 通常のテーブル `search_documents` (post_id, blog_id, 公開リビジョンのタイトルと本文テキスト, published_at) と `post_topics` (post_id, blog_id, 正規化したトピック, published_at)。`posts` のトリガー (migration 0020。`published_revision_id` / `federation_state` / `deleted_at` / `published_at` が変わったときと INSERT) で作り直すので、アプリの公開・配信・取り消し・削除のどの経路でも書き忘れがない。記事・ブログの物理削除は外部キーの CASCADE で消える。リビジョンは追記のみなので `revisions` にトリガーは要らない。読むときも `posts` を結合して同じ条件を見直す (読み取りモデルが古くても隠すべき記事は出ない)。既存記事は migration 内の `INSERT … SELECT` で索引する。
- **索引する本文は公開ページに表示されるテキストだけ** (2026-12-16 セキュリティレビューで変更): Markdown の原文 (`body_md`) は使わない。原文には HTML コメントや、サニタイズで落ちる生 HTML・属性、リンクの URL など、ページに表示されない文字列が入りうるため、検索の当たり外れやスニペットからその存在が漏れる。公開時 (`executePublish`) にレンダリング・サニタイズ済みの HTML からコメント・`script` / `style` / `template` / `noscript`・KaTeX の TeX 注釈・タグと属性を除き、実体参照を戻したプレーンテキスト (`htmlToSearchText`) を `revisions.search_text` に保存し、トリガーはこの列を `search_documents` にコピーする (`revisions.search_text` の更新も公開中の版ならトリガーで反映)。コードブロックは表示されるので含める。migration 0020 より前に公開された版は `search_text` が NULL で、本文は空として索引する (タイトルだけが当たる)。SQL では HTML を安全に除去できないので、管理者がサイト設定の「検索の索引」(`POST /api/admin/search/reindex`、Web セッションの管理者のみ、100 件ずつ、監査ログ `search.reindex`) で保存済みの HTML (無ければ再レンダリング) から埋める。
- **FTS5 を使わない理由**: `wrangler d1 export` は仮想テーブル (FTS5 など) を含むデータベースを書き出せず、バックアップ手順が export に依存しているため。代わりに `search_documents` への `LIKE '%語%'` (語ごとに AND、タイトルか本文、`ESCAPE` でワイルドカードを無効化) で探す。部分一致なので日本語も 1 文字から引っかかる (trigram のような 3 文字の下限が無い)。代償は全件走査で、行数は配信済みの記事数に比例する。そのためクエリは 100 文字・5 語まで、1 ページ 20 件・10 ページまで、送信元 IP ごとに 60 秒 20 回 (Rate Limiting バインディング `SEARCH_LIMITER`、`namespace_id` 4104。IPv6 は /64。本番で未設定なら警告) に制限する。規模が大きくなったら、通常テーブルの 2-gram トークン表 (`search_tokens(token, post_id)`) をトリガーで作る方式に置き換える (export を保ったまま索引で引ける)。
- **照合**: 英字の大文字小文字は区別しない (SQLite の LIKE と `lower()` が ASCII だけを畳むのに合わせ、JS 側も ASCII だけを小文字にする)。全角・半角の同一視 (NFKC) はしない (本文側を正規化していないため)。並びはタイトルに含まれる語の数、次に公開日時の新しい順。結果には本文テキストの一致箇所の前後 60 文字を出し、語を `<mark>` で示す (React の要素として組み立て、HTML は差し込まない)。
- **トピック**: frontmatter の `topics` (Zenn 互換、文字列の配列) を前後の空白を除き ASCII を小文字にして 64 文字以内のものだけ使う (`normalizeTopic`、トリガーの `lower(trim(value))` と一致させる)。記事のデータ (`PublicPost.topics`、`publicTopics`) も同じ正規化 (最大 20 件) で、トピックのリンク・`keywords`・`article:tag` に共通で使う。ページは `/topics/<topic>` (インスタンス全体) と `/@handle/topics/<topic>` (そのブログだけ)。`topics` は予約スラッグなので記事と衝突しない。記事が 1 件も無いトピック・範囲外のページは 404。記事ページのトピックはブログ内のトピックページへリンクし、そこからインスタンス全体のページへ辿れる。
- **SEO**: トピックページは `rel=canonical` (2 ページ目以降は `?page=N` つき) と description を出し、インデックス可能。sitemap には載せない (記事 URL の重複を集めた一覧で、トピックは著者が自由に付けるため薄いページが増えやすい。記事と同じ基準で配信済みの記事から辿れる)。検索ページは `noindex` (SEO の `robotsDirective` で `<meta name="robots">` と `X-Robots-Tag` を付ける) で、`robots.txt` でも `/search` を Disallow する。サイトのトップの `WebSite` JSON-LD の `SearchAction` は `/search?q={search_term_string}` を指す (クローラーによる D1 の走査を避ける)。
- **導線**: ヘッダーに検索フォーム (`GET /search?q=`。JS 不要)。設定項目は無い (監査ログの対象になる操作も無い)。

### 4.1 公開済み記事を編集したとき
1. 編集は新しいリビジョンとして積まれる。公開中のリビジョン(`published_revision_id`)はそのまま残り、読者には以前のリビジョンが見え続ける。
2. 新しいリビジョンも同じ承認フロー(§4)を通る。Approve で `published_revision_id` が切り替わる。
3. コアが `post:afterUpdate` フックを発火する(コアは ActivityPub を知らない)。
4. ActivityPub プラグインがフックを受けて `Update(Article)` を Queue に積む。**数分間の集約(debounce)をかけ、連続した修正は最後のリビジョンだけを配る。** ただし配信済み(`federation_state = delivered`)の記事だけ。初回の配信待ちの間の修正は `Update` を出さず、due の時点の `Create` に含まれる(§4)。
5. Org に再配布している記事(§7.1)は、B の Group も `Update` を Announce する。
6. 削除時は `Delete` と `Tombstone` を配る。

- 下書きの保存や AI の提案は外に出さない。連合に出るのは「初回の配信 (猶予のあと)」と「配信済みの記事の公開リビジョンが切り替わったとき」だけ。
- 配信済みの記事の更新には新たな配信の猶予はかけない(debounce のみ)。
- ActivityPub プラグインを無効にしても、コアの編集と承認の流れは変わらない(フックの受け手がいなくなるだけ)。
- `Article.updated` に更新日時を入れ、本文の末尾に「更新履歴」へのリンクを付ける(履歴表示が有効な場合だけ)。

### 4.2 リビジョン表示(コアの基本機能)
- **リビジョン表示はコア機能として持つ**(2026-12-15 決定)。プラグインにはしない。
- 公開する対象は「公開されたリビジョン」だけ。下書き、AI の提案、却下されたリビジョンは出さない。
- 公開時に `change_note`(変更メモ、任意)と `change_kind`(major / minor)を付けられる。MCP の `publish` / `request_review` にも同じ引数を持たせ、AI に変更メモの下書きを書かせる。
- 表示のレベル:

| レベル | 公開ページに出るもの |
|---|---|
| `off` | 何も出さない(公開日だけ) |
| `updated` | 「最終更新: 日付」 |
| `history` | 上記 + 更新履歴の一覧(リビジョン番号、日時、変更メモ、編集者、AI 関与の有無) |
| `diff` | 上記 + 任意の 2 リビジョンの差分表示(`/posts/:slug/revisions/:n`、`…/diff/:a..:b`) |

- **設定の継承: インスタンス → ブログ(ユーザー / Org)→ 記事。** 下位で上書きでき、未設定なら上位の値を使う。
- **上限はインスタンスの設定を優先する**(2026-12-15 決定)。設定画面では上限を超える選択肢を無効表示にして、選べないようにする。
- 管理者があとから上限を下げると、保存済みの値が上限を超えることがある。そのため、表示時の解決処理でも上限で切り詰める(UI では「上限により history で表示中」と示す)。
- 値の持ち方(案): インスタンスの値は `NOT NULL DEFAULT 'off'` にする。ブログと記事の `null` は「上位の設定に従う」を意味する。継承は必ずインスタンスの値で終わるため、解決後の値が未定義になることはない。
- 「編集者」と「AI 関与」の表示は、それぞれ別のオン/オフにする(Org の記事でメンバー名を出したくない場合に対応するため)。
- ActivityPub の `Update` を配るかどうかは表示設定とは独立させる。リモートのコピーが古いまま残るのを防ぐため、常に配る。

## 5. MCP ツール

| ツール | 必要なスコープ | 備考 |
|---|---|---|
| `list_blogs` / `list_posts` / `get_post` | `posts:read` | |
| `create_draft` / `update_draft(post_id, base_revision_id, …)` | `drafts:write` | 楽観ロック |
| `suggest_edits(revision_id, suggestions[])` | `drafts:write` | 本文を直接書き換えずに提案として出す |
| `render_preview(revision_id)` | `posts:read` | プレビュー URL とリンク切れなどの警告を返す |
| `request_upload_url(filename, mime, size)` → PUT → `finalize_asset` | `assets:write` | 推奨方式。base64 の直接送信は 1〜2MB までの小さな画像のみ |
| `request_review(revision_id, note)` | `review:request` | 人間に通知する |
| `publish(revision_id)` | **`posts:publish`** | 既定ではトークンに付与しない。付与時もサーバー側の `agent_policies` で判定。`destructiveHint` を付ける。配信は必ず猶予のあと(§4) |
| `deliver_now(post_id, confirm_token?)` | **`posts:expedite`** | 配信待ちの記事の配信を前倒しする。下記 |

- プラグインが `mcpTools` を追加できる(例: i18n が `translate_post` を追加)。
- 「AI が最後まで投稿できる」は、**同意画面で `posts:publish` を渡し、かつブログ側の自動公開ポリシーを有効にする**という二重のオプトインで実現する。
- 人間用の「今すぐ配信」「配信を取り消す」と approve は MCP に出さない。`deliver_now` は配信の前倒しだけで、サイト公開前の予約には使えない(`not_published`)。人間が配信を取り消した記事も前倒しできない(`withheld`)。
- `deliver_now` の条件: スコープ `posts:expedite`(同意画面で既定オフ)、インスタンス設定 `allowAgentExpedite` とブログ設定 `allowAgentExpedite`(どちらも既定 false。インスタンスが false ならブログの設定欄は無効表示)、エージェント公開ポリシーが有効(許可クライアントも見る)、トークンのユーザーが approve 権限を持つこと。
- 二段階: 1 回目は配信せず、タイトル・公開リビジョン番号・配信先(フォロワーのサーバー数)と `confirm_token` を返す。トークンは KV に SHA-256 のハッシュで保存し、記事・公開リビジョン・クライアント・ユーザーに束縛したワンタイム。2 回目は 1 回目から 30 秒以上 10 分以内だけ有効で、外れたら `too_soon` / `expired`(不明・他クライアントのトークンも `expired`)/ `revision_changed` / `used` で拒否する。
- 成功時は即配信し、日次上限はエージェント公開と共通(`AgentQuotaService.reserve` → `reserveAgentQuota` の 1 文の INSERT ... SELECT で `post.agent_publish` と `post.deliver_now` のエージェントの行を数える。TOCTOU なし)。監査ログ `post.deliver_now`、ブログの owner / admin / editor に通知 `post_delivered_by_agent`。KV は結果整合なのでワンタイム性は「使用済みの記録 + D1 の `pending → delivered` の条件付き更新」で二重配信を防ぐ。

## 5.1 エージェントのレート制限 (2026-12-15 追加)

AI エージェントによる大量投稿を防ぐため、MCP 経由の操作に 2 種類の制限をかける。Web 画面で人が行う操作 (セッションの principal) は数えず、制限もしない。

**短時間のバースト (接続ごと)**: 接続 = OAuth グラントのユーザー + エージェントのクライアント。

| バケット | 既定 | 対象 |
|---|---|---|
| `calls` | 60 回 / 60 秒 | すべてのツール呼び出しと、それ以外の MCP リクエスト (initialize、tools/list など) |
| `writes` | 10 回 / 60 秒 | `readOnlyHint: true` でないツール (プラグインのツールで注釈が無いものも書き込み扱い) |

- Workers の Rate Limiting バインディング (wrangler `ratelimits`、`MCP_CALL_LIMITER` / `MCP_WRITE_LIMITER`) があればそれを使う。キーはユーザー ID + クライアント ID の SHA-256。バインディングはリセット時刻を返さないので `retry_after` は 1 周期 (60 秒)。
- バインディングが無い (ローカルなど) ときは KV (`KV`) の固定窓 (1 分) で数える。KV も無ければ制限しない。どちらも結果整合なので厳密な回数ではなくブレーキ。
- 公開デプロイ (`isPublicDeployment(BETTER_AUTH_URL)`) でバインディングも KV も無いときは、isolate ごとに 1 回警告をログに出して動き続ける (fail-open)。書き込みを全部止めるとエージェント連携ごと使えなくなるため。そのときも下の日次上限は D1 で厳密に効く。
- 上限値はデプロイの設定 (`ratelimits` の `simple.limit` / `period`) で決まり、`MCP_BURST_LIMITS` (packages/server/src/mcp/rate-limit.ts) と揃える。インスタンスの画面からは変えない。

**1 日あたりの量 (ユーザーごと、全エージェント合算)**: 直近 24 時間 (ローリング)。D1 の `audit_log` から数える (エージェントの行 = `agent_client_id` あり、`actor_user_id` で絞る。索引 `audit_log_actor_created_idx`)。

| 種類 | 数える監査アクション | 既定の上限 |
|---|---|---|
| 下書きの新規作成 (`drafts`) | `post.create_draft` | 20 |
| レビュー依頼 (`reviews`) | `post.request_review` | 30 |
| エージェント公開 (`publishes`) | `post.agent_publish` + `post.deliver_now` (ブログのポリシーの日次上限と同じ数え方) | 5 |
| 画像アップロード (`uploads`) | `asset.upload` + `asset.request_upload` | 100 |
| Zenn 取り込み (`imports`) | `zenn_import.run` (`metadata.quotaAmount` = 記事数を合計) | 50 |

- 上限はインスタンス管理者がサイト設定 (`instance_settings.agent_daily_*`) で決める。0 はその操作をエージェントに禁止する。
- ブログの管理者はエージェントポリシーで、そのブログ内の値をより厳しくできる (`agent_policies.daily_{draft,review,upload,import}_limit`、null はインスタンスの値)。インスタンスの値を超える指定は `validation` (`exceeds_instance_limit`) で拒否し、あとからインスタンスの値を下げたときは実行時に小さいほうを使う。ブログ側はそのブログでの全ユーザーのエージェントの合計を数える。公開のブログ側上限は従来の `dailyLimit` (公開と配信の前倒しの合計) で、これもインスタンスの `publishes` で頭打ちにする。
- 判定はサービス層が行う: 数える操作 (`PostService.createDraft` / `requestReview` / `agentPublish` / `agentDeliverNow`、`AssetService.uploadDirect` / `requestUpload`、Zenn 取り込みの `run`) は実行前に `AgentQuotaService.reserve()` で枠を取る。組み込みのツール・プラグインのツール (`translate_post` など)・HTTP API のどこから呼ばれても 1 回だけ数えられる。
- 予約は操作自身の監査行を `reserveAgentQuota` の 1 文の `INSERT ... SELECT ... WHERE (ユーザーの使用量) + amount <= 上限 AND (ブログの使用量) + amount <= 上限` で入れる (D1 は 1 文ずつ直列に実行するので、同時の呼び出しでも上限を超えない)。操作の後で対象 ID などを `completeAuditReservation` で埋める。
- 操作が失敗したら予約を戻す: 行は消さず action を `<action>.aborted` に変えて監査の記録として残し、数えない (公開の `post.agent_publish.aborted` と同じ)。戻すのに失敗したときは窓を出るまで使用済みのまま (上限を超える方向には外れない)。
- `ctx.checkQuota(kind, blogId, amount)` は数えない読み取りだけの事前確認として残す (重い処理の前に断りたいプラグイン向け)。組み込みのツールはもう呼ばない。
- Zenn 取り込みがバックグラウンドで作る下書き・レビュー依頼・画像は、principal の `batch: 'zenn_import'` を監査の `metadata.batch` に残し、日次の数から外す (取り込みは `imports` として 1 記事 1 件で数える)。

**超過時**: MCP ツールは `isError` の構造化エラーを返す。

```json
{ "error": "rate_limited", "message": "Daily limit reached: 20/20 new drafts in the last 24 hours for this user (all agents). Retry after 3600 seconds ...",
  "retry_after": 3600,
  "details": { "limit": "daily", "kind": "drafts", "scope": "user", "max": 20, "used": 20, "window_seconds": 86400, "retry_after": 3600 } }
```

- `limit`: `burst_calls` / `burst_writes` / `daily`。`scope`: `connection` / `user` / `blog` (`blog_id` 付き)。`retry_after` は秒。日次では窓の中で最も古い操作が抜けるまでの秒数。上限 0 (禁止) と、1 回の要求が上限そのものより大きいときは `null` (待っても通らない)。
- ブログのポリシーの日次上限 (公開・配信の前倒し) も `rate_limited` (details に `reason: 'agent_policy'`, `rule: 'daily_limit'` を残す)。
- ツール呼び出し以外の MCP リクエストがバーストを超えたときは HTTP 429 + `Retry-After` で同じ形の JSON を返す。REST API でも `DomainError('rate_limited')` は 429 + `Retry-After`。
- MCP サーバーの instructions に、`retry_after` まで待つこと・再試行をループしないこと・日次上限はユーザーに伝えることを書く。
- 監査ログ `agent.rate_limited` (metadata に上記 details とツール名)。ループするエージェントで溢れないよう、接続・制限・種類・スコープごとに 5 分に 1 行 (KV で重複を抑止)。

**可視化**: `GET /api/agents/usage` (Web セッションのみ) が自分の上限・直近 24 時間の使用量 (全エージェント合計と接続ごと)・次に枠が空く時刻を返す。ダッシュボードの「接続中のエージェント」に表で出し、各接続にも使用量を出す。ブログ設定の「エージェント」欄はブログでの使用量と適用される上限を出す。

## 6. プラグインアーキテクチャ(2 層)

1. **Native(ビルド時、信頼済み)**: `definePlugin({ name, hooks, routes, migrations, mcpTools, markdown, adminUi })`。設定ファイルに書いて再デプロイする。ActivityPub と i18n はこの層。
2. **Sandboxed(ランタイム、任意)**: Cloudflare の Dynamic Workers(Worker Loader)で isolate を分け、`globalOutbound` を制限し、機能は RPC binding で渡す(EmDash と同じ方式)。Webhook、POSSE、通知、推敲ルール向け。Vercel では無効になる。
- 主なフック: `markdown:extend`、`post:beforePublish`(ゲート、拒否できる)、`post:afterPublish`、`routes:register`、`mcp:registerTools`、`admin:panels`
- Phase 1 では Native 層だけを作る。

## 6.1 テーマとサイトのカスタマイズ(2026-12-15 追加)

**サイト名、ロゴ、ファビコン、OGP 画像、カラーテーマ、スタイルは、インスタンスごとに自由に設定できる。** mAIblog のロゴ(`docs/brand/final`)はソフトウェアとしての既定値で、各インスタンスが差し替える。

- **設定の階層**: インスタンス(サイト全体)→ ブログ(ユーザー / Org)。ブログ単位で上書きできる項目(アクセントカラー、ヘッダー画像、ブログ名、アイコン)と、インスタンスでのみ設定できる項目(サイト名、ロゴ、テーマ本体)を分ける。管理者は、ブログごとの上書きを許可するかどうかを決められる。
- **ダークモード用のロゴ**(2026-12-16 追加): ロゴとは別に任意で登録できる (`instance_settings.logo_dark_asset_id`、`site_assets.kind = 'logo_dark'`)。標準ロゴと同じ `.logo-light` / `.logo-dark` の切り替えで、`prefers-color-scheme: dark`(`data-theme='light'` のときを除く)と `data-theme='dark'` のときに表示する。ロゴが未設定なら使わない(標準ロゴは自前のペアを持つ)。
- **ブログの見た目の設定画面**(2026-12-16 追加): ダッシュボードのブログ画面「見た目」で、ブログを管理できる人 (`manage`) がアイコン・ヘッダー画像 (ブログの assets にアップロードして id で設定)・アクセントカラーを変える。変更は Web セッションからだけ受け付け、監査ログ (`blog.appearance`) に残す。インスタンスが上書きを許可していなければ画面で変更できない旨を示す。ブログのアイコンにもダークモード用 (`blogs.icon_dark_asset_id`) を任意で設け、サイトのロゴと同じ `.logo-light` / `.logo-dark` で切り替える(アイコンが未設定なら使わない)。アイコンとヘッダー画像は ActivityPub の Actor の `icon` / `image` にも載せる(ダーク用は載せない)。
- **テーマの実体は「デザイントークン + CSS」で、JS は含まない。** 実行時にインポートしても安全に扱えるようにするため。
  - `theme.json`: `name`, `version`, `author`, `license`, `tokens`(color.light / color.dark、font、radius、spacing、content-width)、`layout`(組み込みレイアウトの選択: `list` / `cards` / `magazine`、ヘッダー形式)、`assets`(フォント、画像)
  - `theme.css`(任意): 追加の CSS。`@layer theme` に閉じ込め、`@import` と外部 URL は、宣言したアセットに限って許可する。サニタイズしてから保存する。
  - 配布形式は `.zip`(`theme.json` + `theme.css` + `assets/`)。管理画面からインポートとエクスポートができる。アセットは R2 に保存する。
- **描画**: トークンは CSS カスタムプロパティ(`--mb-color-bg` など)として `<head>` に注入する。ライトとダークは `prefers-color-scheme` と手動の切り替えの両方に対応する。Markdown 本文の CSS(`packages/markdown/styles.css`)もこのトークンを参照する。
- **プレビュー**: インポートしたテーマは、適用前に管理画面でプレビューできる(記事の承認フローと同じ「確認してから適用」の考え方)。
- **コードを含むテーマ**(React コンポーネントでレイアウトを差し替えるもの)は Native プラグイン(§6)として扱い、ビルド時に組み込む。
- **利用規約とプライバシーポリシー**(2026-12-15 追加): インスタンスの設定 (`instance_settings` の `terms_markdown` / `privacy_markdown` と更新日時) に Markdown で持ち、`/terms` と `/privacy` で記事と同じレンダラー(サニタイズ済み)で表示する。未設定なら 404 で、フッターと新規登録の画面のリンクも出さない。両方あるときだけ、登録ボタンを「利用規約とプライバシーポリシーに同意して登録」にする(GitHub での登録も同じ)。同意の記録は持たず、ボタンの文言で同意を示す。編集はインスタンス管理者の Web セッションに限り、監査ログには本文を残さない。保存する情報と削除の方法をまとめた日本語の雛形をコア (`legalTemplate`) に持ち、管理画面から挿入できる。
- 組み込みテーマ: `default`(墨グレー #2b2d31 / #efeeeb、Barlow Condensed の見出し)と、ダークを基調にした 1 種類程度。

## 6.2 問い合わせフォーム (2026-12-16 追加)

- **2 種類、どちらも任意で既定は無効**: インスタンスの運営者あて (`/contact`、`instance_settings.contact_*`、インスタンス管理者がサイト設定で有効化) と、ブログごと (`/@handle/contact`、`blog_contact_forms`、ブログを管理できる人 = 個人ブログのオーナー / Org の owner・admin がブログ設定で有効化)。`contact` は予約スラッグ。ページには誰あてかを目立つ位置に書く。運営者のフォームは「各ブログの記事や著者への問い合わせは受け付けていない」、ブログのフォームは「このサイトの運営者への問い合わせではない」(運営者のフォームが開いていればそのリンクも出す)。開いているフォームだけ、フッター / ブログのトップ・記事ページにリンクを出す。
- **送り先**: メールと Webhook のどちらか、または両方 (有効化にはどちらかが要る)。実際に届く送り先 (メールを送れる構成での、確認済みで有効な送り先、または停止中でない Webhook) が 1 つも無いフォームは、有効のままでも公開しない (ページ・送信とも 404、フッターなどのリンクも出さない)。設定画面には「現在届く送り先がないため公開されていません」と出す。有効にするときの判定でも停止中の Webhook と送れない送り先は数えない。
  - メールの宛先は入力させない (オープンリレーを防ぐ)。候補は「確認済みメールアドレスを持つ有効なユーザー」のうち、運営者フォームならインスタンス管理者、ブログならそのブログのオーナー / 管理者。ユーザー ID で持ち、配送のたびに候補に残っているかを確かめ直す。送信者が入力したアドレスは確認せず Reply-To に入れ、本文に「未確認のアドレス」と書く。件名・名前・アドレスは制御文字と改行を落としてからヘッダに使う。メールを実際に送れない構成 (`EMAIL` / `MAIL_FROM` が無く、`BETTER_AUTH_URL` がローカルでない) ではメールの送り先を選んだまま有効にできない (`email_unavailable`、設定画面に理由を出す)。その構成の問い合わせ用メーラーは送信を失敗させる (コンソールに出して届いたことにしない)。ローカルのコンソール出力でも本文は出さない。宛先ごとのメールの上限 (`mailerFor` の 1 分 1 通・1 日 10 通) は使わない (パスワード再設定の枠を食うため)。量はフォームごとの日次上限で抑える。
  - Webhook は https のみ。資格情報入りの URL、localhost / `.local` などの名前、IP リテラルのループバック・プライベート・リンクローカル・CGNAT・ドキュメント用・マルチキャストなど (IPv6 は 2000::/3 のグローバルユニキャスト以外すべて) を拒否する。保存時と配送時の両方で検査する。名前解決はしない (Workers の外向き fetch はプライベートアドレスに届かない)。形式は generic JSON / Slack / Discord。generic は `X-MAIblog-Signature: t=<unix 秒>,v1=<hex>` (HMAC-SHA256、対象は `<t>.<本文>`) を付ける。秘密鍵は URL を設定・変更したとき (と作り直したとき、generic に切り替えたとき) に作り、その応答でだけ平文で返し、以後はマスク。generic 以外の形式では鍵を消す。Slack は `<` `>` `&` をエスケープ、Discord は Markdown の記号 (`` [ ] ( ) < > * _ ~ ` | # - \ ``) をエスケープし、`allowed_mentions: { parse: [] }` でメンションを無効化。受け付け時にメッセージ ID (UUID) を作ってジョブに入れ、全形式で `X-MAIblog-Delivery` ヘッダ、generic では本文の `id` にも入れる (再送でも同じなので受け取り側が重複を除ける)。Webhook は URL を入れたユーザー (`webhook_set_by_user_id` / `contact_webhook_set_by_user_id`) に紐づけ、配送のたびにその人がまだフォームを管理できる (有効なインスタンス管理者 / ブログの manage 権限を持つ有効なユーザー) かを確かめ、外れていれば送らない (設定画面に停止中と出す。管理者が URL を入れ直すと引き継ぐ)。タイムアウト 10 秒、リダイレクトは追わない (3xx は失敗)。
- **配送**: 受け付けたメッセージは `contact.deliver` ジョブとして `m-ai-blog-jobs` に送り、D1 には本文を保存しない。ジョブは送り先ごと (`email:<userId>` / `webhook`) に配り、失敗したものだけを `pending` に残して 1・5・15・60 分後に送り直す (最大 5 回)。ログと監査にはフォームの種類と件数だけを残す。
- **スパム対策**: Cloudflare Turnstile (サイトキーは var `TURNSTILE_SITE_KEY`、シークレットは secret `TURNSTILE_SECRET_KEY`。どちらか無ければ有効化もページ表示もしない fail closed)。Siteverify は remoteip つき、idempotency_key つきで 5xx / ネットワークエラーのときだけ 1 回送り直す。本番キーでは hostname (`BETTER_AUTH_URL` のホスト) と action (`contact`。空の action も拒否) も照合する。`BETTER_AUTH_URL` がローカルでなければ公式のテスト用キー (誰でも通る) は未設定として扱う。送信元 IP ごとの Rate Limiting バインディング `CONTACT_LIMITER` (60 秒に 5 回。キーは IPv4 ならアドレス、IPv6 なら /64。本番で未設定なら isolate ごとに 1 回警告を出す) と、フォームごとの UTC 日次上限 50 件 (`contact_daily_counts` を 1 文の upsert で数える。`reauth_attempts` と同じ方式。設定画面に今日の件数と「本日上限到達」を出す) と honeypot。入力は名前 100・メール 254・件名 200・本文 5000 文字まで。
- **設定の変更**は Web のセッションに限る (MCP / OAuth トークンでは不可)。監査ログ `contact.update` には有効 / 無効、受け取り手の人数、Webhook のホスト名と形式、鍵を作ったかどうかだけを残す (URL 全体と秘密鍵は残さない)。

## 7. ブログ同士のフォロー

- 各ブログを ActivityPub の Actor にする(`@blog@host`)。記事は `Article`(全文 HTML、`summary`、FEP-b2b8 の `preview` Note 付き)として配信する。
- 記事の `Create` は公開時ではなく配信の due(§4 の猶予のあと)に `post:federate` フックで送る。outbox、`/ap/articles/:id`、記事 URL の JSON-LD、NodeInfo の記事数は配信済みの記事だけを数える。Org への掲載申請(`Offer`)も配信済みの記事に限る(`not_delivered`)。
- ログインユーザーは、自分の Actor から `Follow` を送る。受け取った `Create(Article)` は `inbox_items` に保存し、マイページで一覧表示する。
- 同じソフト同士は NodeInfo の `software.name` で判別し、拡張機能(リアクションの同期など)を有効にする。
- 同一インスタンス内のフォローは DB の参照だけで済ませる(連合を通さない)。
- フォロー対象が RSS しかないサイトの場合は、フィードのポーリングに切り替える(後回し)。

## 7.1 サーバーをまたいだ Org への共同公開

「サーバー A のユーザーの記事を、サーバー B の Org の記事としても公開し、B のメンバーも編集できる」機能。

**原則: 記事の正本(canonical)は 1 つだけ置き、作者のサーバー A に持たせる。** ActivityPub はオリジンが同じ actor からしか Update を受け付けない(FEP-fe34)ため、B が A の記事を直接書き換える標準の方法はない。そこで「公開」は標準の仕組み、「編集」は独自の委任 API で実現する。

| 機能 | 方式 |
|---|---|
| Org の表現 | Org を **`Group` actor**(FEP-1b12)として公開する。メンバー権限は FEP-5219 の `affiliations` に揃える |
| 掲載申請 | A から B の Org へ `Offer{Article}` を送る。B の editor 以上が承認したら `Accept` を返す |
| 再配布 | B の Org が `Announce`(`audience` = Org)で配る。B の Org ページは複製を表示し、`rel=canonical` で A を指す |
| 共著の表示 | FEP-336f / FEP-f12e に寄せる(`attributedTo` は作者 1 人のまま。共著者の表示は権限を伴わない) |
| リモート編集 | A が **記事単位・期限付きの委任グラント** を B の Org に発行する(許可する操作: suggest / edit / publish)。B の UI は、B のサーバーを経由して A の編集 API を呼ぶ(サーバー間 OAuth、HTTP Signatures で B を認証) |
| 競合 | A 側でリビジョンに `If-Match` をかける楽観ロック。衝突したら差分マージ画面へ回す。リアルタイム共同編集は後で DO + CRDT で追加する |
| 承認フロー | 委任された編集も A の承認フロー(§4)に乗る。Org 側に別の承認が必要なら、`post:beforePublish` で B の Accept を待つ |
| 取り消し・削除 | 作者か Org のどちらからでも委任を取り消せる。取り消したら `Undo{Announce}` を出す。A で記事を削除したら B は掲載を外す |
| Mastodon などからの見え方 | 「A のユーザーの Article を B の Org がブーストした」ように見える |

- 同じソフト同士(NodeInfo で判別)の場合だけ、委任編集 API と共著表示を有効にする。それ以外の実装には標準の AP の範囲で見せる。
- 実装は Phase 3 以降。まず「同じインスタンス内の Org 記事」を作り、次に「リモート掲載(Offer/Announce)」、最後に「リモート編集の委任」の順に進める。

## 7.2 委任編集の認可方式の比較

| | A. OAuth access token | B. 署名付き capability token(UCAN / Biscuit 系) | C. 付与レコード + HTTP Signatures(推奨) |
|---|---|---|---|
| 権限の実体 | A サーバーの KV にあるトークンと props | トークン自体(A が署名) | A サーバーの D1 にある `edit_grants` 行 |
| B の認証方法 | Bearer トークン | トークン + B の鍵による所有証明 | B の Org / メンバー actor の HTTP Signature(AP で実装済みのもの) |
| 発行の流れ | B を OAuth クライアントとして登録し、作者が A で同意する。記事単位の権限は RAR(`authorization_details`)で表す | A が署名して `Offer` に同梱して送る | 作者が A で付与し、`Offer` で通知する |
| Org 内のメンバーへの権限の再委任 | B が自前で管理する(A からは見えない) | トークンの連鎖で権限を狭めて渡せる。A が検証できる | B がメンバー actor で署名し、A は Org の `affiliations` を参照する |
| 取り消し | 即時(行を削除するだけ) | 期限切れを待つか、失効リストを持つ | 即時 |
| 秘密情報の保管 | B が refresh token を保管する | B がトークンを保管する | 不要(鍵は AP 用に元からある) |
| 新しく作るもの | OAuth サーバー間フローとリフレッシュ処理 | トークン形式、検証ライブラリ、リプレイ対策 | 付与テーブルと検証ミドルウェア |

**C を採用(2026-12-14 決定)。** 正本は常に A にあり、編集リクエストは必ず A に届くので、A が DB を引くことはコストにならない。その場合、B の「サーバーに問い合わせずに検証できる」という利点は効いてこない。認証には ActivityPub 用に必ず実装する HTTP Signatures を流用できる。B の「Org 内で権限を狭めて渡す」機能が必要になったら、C の付与レコードを正としたまま、B 形式のトークンを後から追加できる。

### 7.3 C 方式の実装時の注意
- **リプレイ対策**: 署名の対象に `Date` と `Digest`(または `Content-Digest`)を含め、時刻のずれは ±5 分まで許す。書き込みは `If-Match: <revision>` を必須にして、同じ要求を 2 回処理しても結果が変わらないようにする。
- **鍵のローテーション**: 署名の検証に失敗したら actor の鍵を取り直して 1 回だけ再検証する(Fedify の標準の動き)。
- **所属確認のキャッシュ**: Org の `affiliations` は短い TTL(例: 5 分)でキャッシュする。メンバーを外してから A 側に反映されるまでの遅れはこの TTL で決まる。
- **任意の絞り込み**: 付与レコードに `allowed_members`(省略可)を持たせ、Org を完全には信頼しない場合はメンバーを個別に指定できるようにする。
- **ブラウザと AI エージェント**: B のメンバーのブラウザや MCP クライアントは actor の鍵を持たないので、必ず B のサーバーを経由して代理で署名させる。
- **監査**: A は編集ごとに「署名した actor、Org、付与 ID、リビジョン」を `audit_log` に残す。

実装メモ (Phase 3C):
- 所属確認は Org の Actor URI に `/members` を付けた OrderedCollection (メンバーの Actor URI の一覧) で行う。同じソフトウェア同士の取り決めで、付与の作成時に相手が同じソフトウェアの Group であることを確かめる。
- Fedify の文書ローダーは取得結果をキャッシュするので、鍵の取り直しとメンバー一覧の取得にはキャッシュしないローダーを使う (鍵は検証失敗時に 1 回だけ)。
- B が A の API を呼ぶ先は、付与を出した Actor と同じオリジンの `/api/federated/posts/<id>` に限り、公開アドレスの https だけを許してリダイレクトには従わない (SSRF 対策)。
- 付与の通知は `Offer{object: 付与の文書}`、取り消しは `Undo{Offer}`、Org からの返上は `Reject{Offer}`。権限の正本は常に A の `edit_grants`。

## 7.4 認証 (2026-12-15 追加、同日改訂)

- **ログイン手段**: メール + パスワード、GitHub (GITHUB_CLIENT_ID/SECRET があるときだけ)、パスキー (`@better-auth/passkey`、rpID は BETTER_AUTH_URL のホスト)。どのサインアップ経路も Better Auth の `databaseHooks.user.create.before` で登録方式・招待・BOOTSTRAP_TOKEN を通る。パスキーは既存アカウントへの追加だけで、パスキーによる新規登録はしない (`registration.requireSession` 既定のまま)。最後のログイン手段 (パスワード・GitHub の account 行とパスキーの合計が 1 つ) は外せない (`LAST_LOGIN_METHOD`)。
- **メール**: core の `EmailPort` (本番は Cloudflare Email Sending の `send_email` バインディング、ほかはコンソール出力)。同じ宛先に 1 分 1 通・1 日 10 通 (KV、宛先はハッシュで保存)。サインアップと再設定で上限に当たったときは黙って捨て (アカウントの有無を漏らさない・登録を失敗させない)、確認メールの再送・メール変更・確認では 429 を返す。
- **メール確認の要否**: 以下の制限はメールを実際に送る構成 (`EmailPort.delivers`、つまり `EMAIL` バインディングと `MAIL_FROM` の両方がある) のときだけ有効になる。送らない構成 (ローカル・自前ホスト) では誰も確認できないので、すべて無効になる。
- **未確認ユーザーのパスワードサインイン**: パスワード照合のあとの `databaseHooks.session.create.before` で、`/sign-in/email` かつ `emailVerified` が false のユーザーを 403 `EMAIL_NOT_VERIFIED` で止め、そのたびに確認メールを送り直す (宛先ごとの上限に当たったら黙って捨てる。前のリンクはまだ有効)。パスワード照合の後なので、誤ったパスワードには何も漏らさない。インスタンス管理者 (`role = 'admin'`) は除外する (メール設定を誤ったときに管理画面へ入れなくなるのを避けるため)。Better Auth の `requireEmailVerification` は全経路一律なので使わない。
- **自動サインインしない**: メール確認が有効な間はサインアップ直後に自動でサインインしない (`autoSignIn: false`)。確認リンクを開いてもサインインしない (`autoSignInAfterVerification: false`)。リンクはメールボックスの持ち主であることを示すだけで、パスワードを知っていることは示さないため。確認後は `/login?verified=1` に戻り、本人がパスワードでサインインする。
- **確認時の破棄 (アカウントの先取り対策)**: 他人のアドレスで先に登録した者が、本当の持ち主が確認した後まで使える入口を残せないようにする。未確認のアカウントが確認されたとき (`emailVerification.beforeEmailVerification`、確認済みのアカウントでは呼ばれない) に、そのユーザーのパスキー、パスワード以外の連携アカウント (GitHub など)、全セッションを削除する。パスワードは残す (確認したのが持ち主なら、それは持ち主自身が登録したパスワード)。
- **パスワード再設定**: 未確認のアカウントでパスワードを再設定したら、上と同じ破棄をしたうえで確認済みにする (再設定のリンクがメールボックスに届いたことは確認と同じことを示す)。再設定ではどのアカウントでも全セッションを失効させる (`revokeSessionsOnPasswordReset`)。
- **未確認ユーザーはログイン手段を足せない**: `/passkey/generate-register-options`、`/passkey/verify-registration`、`/link-social` は、セッションのユーザーが未確認なら 403 `EMAIL_NOT_VERIFIED_FOR_LOGIN_METHOD`。GitHub でのサインイン時の暗黙の連携 (同じアドレス) は Better Auth の既定どおり、GitHub 側の確認済みアドレスとローカル側の確認済みアドレスの両方を必要とし、別ユーザーに連携済みの GitHub アカウントは動かさない。サインイン中の手動連携では GitHub のアドレスが違ってもよい (`allowDifferentEmails`)。
- **確認済みアドレスが要る操作**: `ServiceConfig.requireVerifiedEmail` (メール送信が設定済みのとき true) の間は、他人に届く・他人を巻き込む操作を `forbidden / email_unverified` で止める (core の `requireVerifiedEmail`)。対象は `PostService.approve` (公開の承認)、`PostService.agentPublish` (エージェントによる代理公開。承認と同じ条件)、`PostService.delegatedPublish` (委任公開。承認者として記録される付与元のユーザーを確かめる)、`DelegationService.createGrant` で `publish` を含む付与 (事前の承認にあたる)、`issueInstanceInvite` (管理者招待・Org からの未登録アドレス招待)。下書きの作成・編集・レビュー依頼は止めない。
- **表示名**: サインアップ (`/sign-up/email`) とプロフィール更新 (`/update-user`) で検査し、空 (`DISPLAY_NAME_EMPTY`)、50 字 (コードポイント) 超 (`DISPLAY_NAME_TOO_LONG`)、改行・制御文字 (`DISPLAY_NAME_LINE_BREAK`)、URL らしい文字列 (スキーム、`www.`、よくある TLD の `語.tld`、`DISPLAY_NAME_URL`) を 400 で拒否する。表示名は公開ページや通知メールに出るため (スパムのリンク・偽の文面を防ぐ)。GitHub から来る名前は拒否すると登録自体が失敗するので、制御文字と URL らしい語を取り除いて 50 字に切り詰める (空なら `user`)。
- **BOOTSTRAP_TOKEN (fail-closed)**: 管理者がまだいない間は、BOOTSTRAP_TOKEN を示した登録 (Cookie `mab_bootstrap` か `bootstrap` クエリ、SHA-256 してから定数時間で比較) だけが管理者になり、それ以外は登録方式によらず `BOOTSTRAP_REQUIRED` で拒否する。トークンが未設定なら誰も登録できない (`locked`)。例外は `ALLOW_INSECURE_LOCAL_BOOTSTRAP=true` かつ BETTER_AUTH_URL が loopback / `*.localhost` のときだけ (`open`、最初の登録が管理者)。BETTER_AUTH_URL が未設定・不正なら公開環境として扱う。管理者の確定は `claimBootstrap` の 1 文で原子的に行う。
- **受け入れたリスク**: 攻撃者が被害者のアドレスで登録すると、被害者に確認メールが届く。被害者がそのリンクを (自分の登録だと思って) 開くと、アカウントは確認済みになり、攻撃者が決めたパスワードでサインインできるようになる。確認時にパスキー・連携・セッションは破棄するが、パスワードは持ち主自身の登録と区別できないので残す。確認メールの文面で「心当たりがなければ開かない」ことを伝え、被害者はパスワード再設定で取り戻せる (再設定は全セッションを失効させる)。確認時にパスワードを消して再設定を必須にする案は、正当な利用者全員に余計な手順を強いるので採らなかった。
- 二段階認証 (TOTP) は未実装。設計メモ:
  - Better Auth 組み込みの `twoFactor` プラグイン (`better-auth/plugins/two-factor`) を使う。`users.two_factor_enabled` 列と `two_factors` テーブル (secret と backup codes を暗号化保存) のマイグレーションが要る。issuer は "mAIblog"。
  - 対象はメール + パスワードのログインだけ。GitHub とパスキーは既に第二要素相当なので TOTP を求めない (プラグインの既定動作)。
  - ログイン画面: `signIn.email` が `twoFactorRedirect` を返したら TOTP / バックアップコードの入力欄に切り替える。アカウント設定: パスワード再入力 → QR (otpauth URI) 表示 → コード確認で有効化、バックアップコードの再生成、無効化。
  - 管理者には有効化を促すバナーを出す (強制はしない)。パスワード再設定メールでは 2FA を外さない (外すのは管理者のリセット操作として別途)。
  - MCP / エージェントの OAuth 同意画面は Web セッション前提なので、2FA 済みセッションだけが同意できる形で自然に効く。

## 7.4.1 アカウントの削除とエクスポート (2026-12-15 追加)

- **ブログごとの扱い** (`AccountService.plan`): 個人ブログと、メンバーが自分だけの Org は削除。Org でほかにオーナーがいる、または自分がオーナーでなければメンバーから外れる (`org.leave`、reason: account_deleted)。オーナーが自分だけでほかのメンバーがいる Org は `sole_owner` で拒否し、先にオーナーを移してもらう (勝手に昇格させない)。有効な管理者が自分だけなら `last_admin` で拒否。
- **本人確認** (Web セッションのみ。エージェントは 403): パスワード (Better Auth の `verifyPassword`)、確認メールのワンタイムトークン (KV に SHA-256 で保存、30 分、本人だけが 1 回使える)、または 5 分以内にログインしたセッション (パスキーで再ログインした直後)。加えてハンドル (ブログが無ければメールアドレス) の入力。パスワードとトークンの試行は検証の前に D1 の `reauth_attempts` で数え (`INSERT ... ON CONFLICT DO UPDATE ... RETURNING` の 1 文なので同時のリクエストでも数え漏れない)、15 分の窓で 6 回目以降は検証せずに 429。成功したら数え直す。直前のログインによる確認は秘密を当てる操作ではないので数えない。非 GET は Origin が一致し JSON のときだけ受ける (CSRF)。本人確認は確認文字列とブロッカーの検査のあとに行うので、打ち間違いでトークンを使い切らない。
- **削除の順序**: プランと確認文字列の検査 → 本人確認 (ここまで何も変えない) → 後で要るもの (配信済み記事の ID、R2 のキー、フォロー先) を読む → D1 の batch (1 つのトランザクション) で、予約公開の承認を無効化 (記事は承認待ちへ)、消すブログの監査ログと inbox_items、そのブログへの通報を閉じてスナップショットを消す (§7.6)、actor (cascade で blog・記事・リビジョン・画像の行)、ブロックと本人が出した通報の自由記述 (§7.6)、users (cascade でセッション・ログイン方法・パスキー・メンバーシップ・フォロー・通知) を削除 → 監査ログに `org.leave` と `account.delete` → R2 の画像 → `blog:afterDelete` フック → Undo(Follow) (プラグインは削除済みの Actor も保存済みの鍵で署名する) → OAuth の許可を取り消し (トークンも消える)、認証 Cookie を失効させる。batch のあとの手順は失敗しても残りを続け、失敗した手順を `incomplete` で返す (ログにも出す)。アカウントはもう無いので止めない。D1 は外部キーが常に有効なので、`approvals.approved_by` は `ON DELETE SET NULL` にした (migration 0014、テーブル再作成は `PRAGMA defer_foreign_keys`)。
- **同時実行 (TOCTOU)**: `plan` の判定は読んだ時点のものなので、batch のすべての文に同じ条件を付ける。ユーザーがまだいて、最後の有効な管理者でなく、ほかのメンバーがいる Org の唯一のオーナーでなく、消す Org にほかの人が入っていないこと。条件はトランザクションの中で数え直され、自分の行を消しても偽から真にも真から偽にも変わらないので、batch 全体が実行されるか何も変わらないかのどちらか。2 人の管理者や同じ Org の 2 人のオーナーが同時に退会しても片方は何も変わらずに `last_admin` / `sole_owner` (理由が見つからなければ `account_changed`) で拒否され、R2・ActivityPub の Delete・トークン失効はその場合は走らない。手動のロールバックは無い。管理者の降格・停止 (`AdminService.updateUser`) と Org のオーナーの降格・脱退 (`OrgService.changeRole` / `removeMember`) は、ほかの有効な管理者・ほかのオーナーを数え直す 1 文の条件付き UPDATE / DELETE。
- **監査ログの方針**: 削除したブログの行は消す。ほかの行は残し、操作者 (`actor_user_id`) が NULL になる。`account.delete` 自体は blog / actor / target を NULL にし、件数 (削除したブログ・外れた Org・記事) だけを持つ。メールアドレス・ハンドル・ユーザー ID は残さない。ほかの行の metadata にハンドルなどが含まれる場合 (招待など) は残るが、操作者と結びつかない。
- **ActivityPub**: フックで消えるブログの配信済み記事 ID を `ap_retractions` に、Actor を `ap_deleted_actors` に記録してジョブ (`retract-actor`) を積む。ジョブは 20 件ずつ `Delete(Tombstone)` を送って再投入し、残りが無くなったら Actor の `Delete` (to Public、cc followers、共有 inbox 優先) を送ってから鍵・フォロワーなどプラグインの行を消す。送信中は保存済みの鍵で署名し (新しい鍵は作らない)、Actor の URL は Tombstone (410) を返す。Fedify のキューのメッセージは鍵を含むので、送信を積んだあとに鍵を消してよい。
- **エクスポート**: `GET /api/blogs/:id/export` (`manage` 権限、Web セッションのみ)。`posts/<slug>.md` (編集中の版。frontmatter が無ければ title を付ける)、公開中の版が違えば `posts/<slug>.published.md`、`media/<R2 のキー>` (合計 64 MiB まで。超えた分は `export.json` の `skippedMedia` に)、`export.json` (format: maiblog-blog-export, version 1)。インポートは未実装。
- **制限**: 1 回のリクエストで消すので、記事や画像が非常に多いブログ (数千件) は Workers のサブリクエストや D1 の上限に当たりうる。その場合はジョブで分割する必要がある (未対応)。

## 7.5 Zenn からの取り込み (2026-12-15 追加、plugins/zenn-import)

- **中間形式**: 取り込み元 (GitHub の codeload zip / zip アップロード / Zenn 非公式 API / Markdown 1 件) をすべて `SourceArticle` (slug, title, emoji, type, topics, published, published_at, body Markdown, 元記事 URL, 警告) に変換し、以降のプレビュー・取り込みは共通。
- **外向きリクエスト (SSRF)**: 宛先を `github.com/<o>/<r>/archive/`、`codeload.github.com/<o>/<r>/zip/`、`zenn.dev/api/articles`、Zenn の画像 CDN (`static.zenn.studio/user-upload/`、`storage.googleapis.com/zenn-user-upload/`、`res.cloudinary.com/zenn/`) の https に限り、リダイレクトは手動でたどって毎回検査、さらに Fedify の `validatePublicUrl` で公開アドレスか確かめる。応答は上限バイト数までしか読まない。
- **zip**: fflate の `unzipSync` を 2 回 (名前だけ → 必要なファイルだけ展開)。ファイル数・圧縮サイズ・宣言された展開サイズの合計で制限 (fflate は宣言サイズを超えて展開しない)、`..`・絶対パス・ドライブレター・バックスラッシュ・制御文字を拒否。
- **HTML → Markdown**: turndown + linkedom (`linkedom/worker`、どちらも純 JS で Workers で動く。変換時だけ動的 import)。Zenn の出力 (shiki のコードブロック、`aside.msg`、`details`、`embed-katex`、`zenn-embedded-*` の iframe の `data-content`、脚注) をルールで Zenn 記法に戻し、戻せない埋め込み (HTML 埋め込みなど) は捨てるかリンクにして警告。生の HTML は残さない (`<` はエスケープ)。
- **進め方**: プレビューをジョブ (`zenn_import_jobs` / `zenn_import_items`) として保存。ユーザー名方式は本文取得を、取り込みは記事の作成を、プラグインジョブ (Queue) で数件ずつ進める (D1 / サブリクエストの上限のため)。1 人 1 件の実行中ジョブまで、1 回 500 記事まで。zip は画像のために R2 (`plugins/zenn-import/<jobId>.zip`) に一時保存し、終わったら消す。
- **記事の作成**: コアの `createDraft` (+ 公開済みは `requestReview`)、画像は `AssetService.uploadDirect`。frontmatter に `emoji` / `type` / `topics` / `published_at` / `zenn: {slug, url}` を入れる。スラッグが既存と衝突する記事は上書きせず、別スラッグの指定がなければ実行を拒否 (UI は既定でスキップ)。
- **承認と配信**: 承認は既存の `PostService.approve` (Web セッションのみ) をプラグインのルートからまとめて呼ぶ。配信を既定で止める仕組みは、取り込んだ記事の記録 (`zenn_import_posts`: deliver / list_in_feed / canonical / 元の公開日) と `post:afterPublish` フック: 初回公開時に `publishedAt` を元の公開日にし、deliver でなければ `federationState` を pending → withheld にする (afterPublish は即時モードの executeFederate より前に走るので、猶予 0 でも配信されない)。Zenn で下書きだった記事は新規記事として通常どおり配信する。
- **RSS**: コアのフィードは「配信済み」(delivered) の記事だけを載せる仕様。取り込み記事の「RSS には載せる」は、配信を止めたまま (withheld) フィードにだけ出したいという要求なので、コアに `PostMetaPort.feedListedPostIds` を足し、フィードはポートが返す記事のうち **withheld のものだけ** を配信済みの記事に混ぜる (delivered / pending の扱いは変えない)。プラグインを無効にすると元に戻る。
- **canonical**: 同じく `PostMetaPort.canonicalUrlOf` (https のみ採用)。公開ページの `<link rel="canonical">` を元記事の URL にし、本文の上に元の掲載先を表示する。`PublicPost` に `canonicalUrl` / `emoji` / `articleType` を追加。
- **MCP**: `import_zenn` (requiredScope `drafts:write`、ハンドラで `assets:write` も要求)。preview / status / run のみで、承認・配信の操作はない。ユーザー名方式は `confirm_own_articles: true` が必須。
- **監査ログ**: `zenn_import.preview` (ユーザー名方式では `confirmedOwnArticles`)、`zenn_import.run`、`zenn_import.done`、`zenn_import.approve`、配信を止めたとき `post.withhold_delivery` (reason: zenn_import)。

## 7.6 モデレーション (2026-12-15 追加)

ブロックと通報、管理者によるサーバーのブロック。コアに 3 つの表 (migration `0015_moderation`) を置き、ActivityPub プラグインが連合の入口と出口で強制する。

**表**
- `user_blocks(user_id, kind, value)`: `kind` = `domain` (正規化したホスト名。サブドメインも含む) / `actor` (正規化した Actor URI)。`(user_id, kind, value)` で一意。
- `domain_blocks(domain, severity, reason)`: インスタンス管理者のブロック。`severity` は今は `suspend` だけ (受信も送信もしない)。`reason` は管理者だけが見るメモ。
- `reports`: `target_type` (`post` / `remote_actor` / `remote_object`) と `target_key` (記事 ID / Actor URI / オブジェクト URI。同じものへの通報はこれで束ねる)、通報者、理由 (`spam` / `abuse` / `illegal` / `sensitive` / `impersonation` / `other`)、自由記述 (1000 字まで、`other` では必須)、対象のスナップショット (タイトル、URL、ハンドル)、状態 (`open` / `resolved` / `dismissed`) と対応内容。

**照合** (`packages/core/src/moderation/match.ts`): ホスト名は URL パーサーの正規化 (小文字、punycode、末尾のドット、ポート) をかけてから比べるので、表記の揺れでブロックをすり抜けられない。ドメインはサブドメインも一致、Actor はホスト + パス + クエリで一致 (スキームとポートは区別しない)。IP アドレスと 1 ラベルのホスト名はドメインとして受け付けない。

**ユーザーのブロック** (`ModerationService.block`、Web セッションのみ)
- 入力はリモートアクター ID (UI のボタン)、`@user@host` / アカウントの URL (連合があれば `resolveActor` で Actor URI に直す)、ホスト名。このインスタンスのホストは拒否 (`local_target`)。1 人 1000 件まで。
- 設定した時点で: 一致するリモートのフォローをやめ (`Undo{Follow}` を送る)、タイムラインの該当行を消し、`FederationPort.removeBlockedFollowers` で自分の個人ブログの一致するフォロワーを外す (`Reject{Follow}` を送る)。
- 以降: `Follow` の受信で本人の個人ブログへのフォローを `Reject`、`FollowService.followRemote` は `blocked` で拒否、タイムラインは読み出し時にも `user_blocks` と `domain_blocks` で除外 (作者 URI、届けたアクター、オブジェクト URI のどれかが一致したら出さない)。フォロワーコレクションのディスパッチャーも除外するので、`followers` 宛ての配信にも乗らない。
- Org のブログは従来のブログごとのブロックリスト (`ap_blog_settings.blocked`)。保存時に一致する今のフォロワーも `Reject` して外すようにした。

**通報** (`ModerationService.report`、Web セッションのみ。エージェントは不可)
- 対象: 公開中の記事 (下書き・削除済みは `not_found`、自分の記事は `own_content`)、リモートのアクター、自分のタイムラインの行 (他人の行の ID は `not_found`。IDOR 対策)。
- 連打対策: 1 文の `INSERT ... SELECT ... WHERE` で「通報者の直近 1 時間が 5 件未満、24 時間が 20 件未満」と「同じ対象への未対応の通報が無い」を確かめて入れる。部分一意索引 `reports_open_unique (reporter, target_type, target_key) WHERE status = 'open'` でも二重登録を防ぐ。同じ対象の再通報は既存の通報を返す (`created: false`)。上限超過は `rate_limited` (`report_limit`、429)。
- 管理者全員に通知 `report_created`。監査ログ `report.create`。

**管理者の対応** (`/admin/moderation`、`/api/admin/moderation/*`)
- `resolve` / `dismiss` / `unpublish_post` (`PostService.unpublishAsAdmin`: ブログの非公開化と同じ処理で、配信済みなら `Delete` を送る。ブログの承認者に通知 `post_unpublished_by_admin`、監査 `admin.unpublish_post`) / `suspend_user` (`AdminService.updateUser`。自分と最後の管理者は停止できない) / `block_domain`。
- 対応すると同じ対象への未対応の通報をまとめて閉じる。監査ログ `admin.resolve_report`。

**サーバーのブロック (suspend)**
- `ModerationService.blockDomain`: 正規化して登録 (自インスタンスとその親ドメインは `own_domain`)。そのサーバーのアクターへのローカルのフォローとタイムラインの行を消し、`removeBlockedFollowers({ localActorId: null })` で全ブログのフォロワーを外す。suspend なので `Undo` も `Reject` も送らない。監査 `admin.block_domain`。
- プラグインの設定「ブロックするホスト」(`blockedHosts`) も同じ suspend として扱う (以前は `Follow` に `Reject` を返していたが、何も返さないように変えた)。
- **受信**: プラグインのルートの先頭のミドルウェアで、署名ヘッダー (`Signature` の `keyId`、RFC 9421 の `Signature-Input` の `keyid`) と本文の `actor` がブロック済みのサーバーなら、Fedify に渡す前に 403 を返す。本文は複製をストリームで読み、1 MiB までしか持たない (`Content-Length` が無い本文も上限まで読む。上限を超える本文や申告より長い本文は途中で読むのをやめ、`Content-Length` が不正か上限を超える場合は読まない。どちらも `actor` での判定を省く)。`keyId` での判定は本文によらず必ず行い、Fedify は署名の鍵の持ち主と `actor` が一致しないアクティビティを受け付けないので、大きな本文でブロックをすり抜けることはできない。Fedify の署名検証は相手の鍵を取りに行くので、その前に断れば、ブロック済みのサーバーへの通信もキューへの投入も起きない (4xx は相手のサーバーが再送しない)。検証を通ったあとの inbox リスナーでも各アクティビティのアクターを確かめる (署名の主張と本当の送り手がずれた場合の二重の守り)。
- **送信**: プラグインの `ApRuntime.context()` が返すコンテキストの `sendActivity` を包み、宛先からブロック済みのサーバーを除く (フックやジョブからの配信、委任、掲載はすべてここを通る)。`followers` 宛てはフォロワーのディスパッチャーで除く。`resolveActor` はブロック済みのホストに WebFinger もしない (`instance_blocked`)。
- 解除してもフォロー関係は戻らない (相手から改めてフォローしてもらう)。

**退会との関係** (§7.4.1)
- 退会するユーザーの `user_blocks` は消す (退会の batch の中で。users の削除の cascade でも消える)。本人が出した通報は、理由・対象・日時を管理者のために残し、自由記述を消す。通報者は users の削除で NULL になる (`ON DELETE SET NULL`)。
- 消えるブログへの通報 (`reports.blog_id` が一致) は、退会の batch の中で actor を消す前にスナップショット (タイトル・URL・ハンドル) を消し、未対応のものを `resolved` (`none`、メモ付き) で閉じる。通報者と理由は残すので、同じ相手の再登録などを管理者があとから追える。残る Org のブログの記事への通報は、記事が残るのでそのまま (対象ユーザーだけ NULL)。
- 退会の `Delete` (記事の Tombstone と Actor) も `context()` を通るので、ブロック済みのサーバーには送らない (`followers` 宛てはディスパッチャーで、掲載先の Org 宛てはコンテキストの包みで除く)。
- 「ユーザーを停止」(`suspend_user`) はアカウント・ブログ・記事を残したままログインと操作を止めるだけで、管理者が戻せる。公開中の記事は残るので、必要なら「記事を非公開にする」を併用する。退会は本人だけができ、取り消せない。

**CSRF**: 新しい書き込み API (`/api/moderation/*`、`/api/admin/moderation/*`) は Web セッション (SameSite=Lax の cookie) に加えて `requireSameOrigin` で `Sec-Fetch-Site: cross-site` と別オリジンの `Origin` を 403 にする。

## 7.7 リアクション (2026-12-16 追加)

記事への絵文字リアクション。公開するのは**種類ごとの件数だけ**で、誰がリアクションしたかの一覧は出さない (プライバシー。API の応答にもユーザーやアクターは含めない)。

- **選べる絵文字は固定**: 👍 ❤️ 🎉 😄 🤔 (`REACTION_EMOJIS`、packages/core/src/reactions/emoji.ts)。自由入力・カスタム絵文字は不可。
- **ローカルのユーザー**: `post_reactions(post_id, blog_id, user_id, emoji)`、主キー `(post_id, user_id, emoji)` で 1 ユーザー 1 記事 1 種類につき 1 つ (migration `0021_reactions`。レート制限のカウンタ `reaction_rate_windows` も同じ migration)。公開中 (削除されていない、公開リビジョンあり) の記事だけ。付け外しは `PUT /api/reactions/posts/:id` (`{ emoji, reacted }`、冪等) で、Web のセッションだけ (エージェントのトークンでは不可) + `requireSameOrigin`。件数は `GET /api/reactions/posts/:id` (誰でも。ログイン中なら自分が付けたものも `reacted` で返す)。リアクション自体は監査ログに残さない (件数しか公開しない情報を操作ごとに残さないため)。
- **レート制限**: ユーザーごとに 1 時間 (UTC の毎正時で区切る固定窓) に付けられるのは 60 件まで (`REACTION_HOURLY_LIMIT`)。数えるのは `reaction_rate_windows(user_id, window_start, count)` の加算専用のカウンタで、付けるたびに 1 文の upsert (`contact_daily_counts` と同じ方式) で数えてから追加するので、同時に押しても超えない。外しても減らないので、付け外しを繰り返しても上限を回避できない (現存の `post_reactions` の行を数える方式は、外すと枠が戻るため採らなかった)。固定窓なので窓の境目をまたぐと短時間に最大 2 倍まで通りうるが、下の `REACTION_LIMITER` が短時間の連打を抑える。加えて Rate Limiting バインディング `REACTION_LIMITER` (ユーザーごとに 60 秒に 30 回、付け外しの両方、`namespace_id` 4105) を使う。バインディングが無ければ時間あたりの上限だけ (公開デプロイでは isolate ごとに 1 回警告)。超過は `rate_limited` (`reaction_limit` / `reaction_burst_limit`、429)。
- **ブログ単位の切り替え**: `blog_reaction_settings.enabled` (行が無ければ有効)。ブログを管理できる人 (個人ブログのオーナー、Org の owner / admin) が Web のセッションから変え、監査ログ `reactions.update` に残す。無効にすると記事ページにリアクションを出さず、ローカルの追加は `reactions_disabled`、ほかのサーバーからのものは記録しない。それまでの記録は消さず、有効に戻すとまた出る。ブーストの件数は切り替えと関係なく出す。
- **ほかのサーバー (ActivityPub プラグイン)**: `Like` と `EmojiReact` を受け取り、プラグインの `ap_reactions` に `emoji` 付きで記録する (プラグインのマイグレーション `0004_emoji_reactions` で列を足し、主キーを `(post_id, actor_uri, kind, emoji)` にした。それまでの Like は ❤️ として残す)。content の無い `Like` (Mastodon のお気に入り) は ❤️、Misskey のように content に Unicode 絵文字があればそれ (肌の色・異体字セレクタは無視して照合)、固定の 5 種類以外 (カスタム絵文字 `:name:`、ほかの絵文字) は `other` (「その他」として件数だけ表示)。content の無い `EmojiReact` は数えない。`Undo` は活動 ID と送り手が一致するものだけ消す。
  - 受け付けない: インスタンスでブロックしたサーバー (suspend とプラグインの「ブロックするホスト」)、記事のブログのブロックリスト、個人ブログならオーナーがブロックしたアカウントとサーバー (`isBlocked(data, actor, ownerActorId)`)、リアクションを無効にしたブログ、公開中でない記事 (`ReactionService.remoteTarget` で確かめる)。あとからブロックしても、それまでの記録は自動では消さない。
  - コアは `FederationPort.countReactions` の `emojis` (種類ごとの件数) をローカルの件数と足して表示する。プラグインを無効にするとほかのサーバーからの件数は 0 になる。
- **退会**: 本人の `post_reactions` は退会の batch で消す (users の削除の cascade でも消える)。`reaction_rate_windows` の行は users の削除の cascade で消える。消えるブログの記事へのリアクションも消す。
- 通知は出さない (件数だけの軽い反応なので)。リアクションしたリモートのアクターの一覧も出さない。

## 8. ロードマップ

| Phase | 内容 |
|---|---|
| 0 | Vite+ モノレポの雛形、Hono + RR v8 を CF にデプロイ、D1/Drizzle、Better Auth |
| 1 (MVP) | 記事の CRUD、Zenn 互換 Markdown、R2 画像、リビジョン、プレビュー、Approve → 公開、RSS、トピック |
| 2 | MCP サーバー + OAuth、MCP ツール一式、提案と差分 UI、自動公開ポリシー |
| 3 | プラグイン SDK(Native)、ActivityPub プラグイン、フォローとマイページ |
| 4 | i18n プラグイン、Sandboxed プラグイン、Vercel アダプタ、スクラップ / Book |

### 8.1 進捗(2026-12-15 時点)
- Phase 0〜3 は実装済み。Phase 4 は i18n プラグイン(最小)のみ実装済み。Sandboxed プラグイン、Vercel アダプタ、スクラップ / Book は未着手。
- Workflows は使っていない。公開日時の予約と配信の猶予は Queue(`JOBS`)の遅延メッセージ(`post.publish` / `post.federate`)で実現している(12 時間を超える待ちは再投入)。
- i18n プラグインの実装メモ:
  - 各言語のバージョンは通常の記事(独自の slug、リビジョン、承認フロー)。プラグインのテーブル `i18n_post_locales(post_id, locale, translation_group_id)` で束ね、グループ ID は元記事の ID。
  - 公開ページは `/@handle/<元の slug>?lang=<locale>`(Waku の `[slug]` の下に `[locale]` を置くと `revisions` などと衝突しやすいため、クエリを選んだ)。`hreflang` と `x-default` を出す。
  - コアは `TranslationPort`(`versionsOf`)だけを知る。プラグインを無効にすると切り替えリンクが消え、各バージョンは独立した記事として残る。
  - サイトの UI 文言は日本語のみ。差し込み口として plugin-sdk に `messages`(プラグインごとのメッセージ辞書)と `createTranslator` を用意した。
- slug の予約語(`remote`、`revisions`、`diff`、`feed` など `/@handle/` 配下のパスと重なるもの)は、作成時と変更時にコアで拒否する。既存の記事は対象外。

## 9. 未決事項
- 公開ページの描画方式: **決定**。完全な SSR(Waku の dynamic レンダリング)。Markdown → HTML は保存時に 1 回だけ行い、リビジョンに保存した HTML を返す。KV/R2 のキャッシュは負荷を見てから検討する。
- ActivityPub の扱い: **決定**。「既定で有効なプラグイン」(`plugins/activitypub`)。無効にしてもコアの編集・承認は変わらない。
- 一覧とフィードでの翻訳バージョンの扱い: 現状は各言語のバージョンが別の記事として並ぶ。元記事だけを出して言語をまとめるかは未定。
- ActivityPub の `contentMap` / `nameMap`: 翻訳バージョンを 1 つの Article の多言語表現として配るか、別々の Article として配るか(現状は別々)。
- Sandboxed プラグイン(Dynamic Workers)の RPC の範囲と権限モデル。
- Vercel アダプタ(node-postgres)で D1 固有の機能(`plugin_migrations` の素の SQL など)をどう扱うか。
- リアルタイム共同編集(DO + CRDT)を Waku の Worker とは別の Worker にする時期。
