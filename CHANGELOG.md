# Changelog

mAIblog の主な変更を記録します。形式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/)、バージョンは [Semantic Versioning](https://semver.org/lang/ja/) に従います。1.0.0 までは minor の更新でも互換性のない変更が入ることがあります。

## [Unreleased]

### Added

- アカウントの削除 (退会)。アカウント設定 (`/account`) の「アカウントを削除」から、パスワード・パスキー・確認メールのどれかで本人確認をして、ブログのハンドル (ブログが無ければメールアドレス) を入力すると削除できます。自分だけのブログ (個人ブログと、メンバーが自分だけの Org) は記事・リビジョン・画像 (R2) ごと削除し、ほかにオーナーがいる Org からはメンバーを外れるだけです。オーナーが自分だけでほかのメンバーがいる Org があるとき、インスタンスの最後の管理者のときは削除できません。ログイン方法・パスキー・セッション・接続中の AI エージェント (OAuth の許可とトークン) も消えます。Web のセッションからしか操作できず、パスワードと確認メールのトークンは 15 分に 5 回までしか試せません (D1 で原子的に数えるので、同時に送っても超えません)。
- ブログのエクスポート (`GET /api/blogs/:id/export`)。記事の Markdown (公開中の版と編集中の版が違えば両方)、画像、メタデータ (`export.json`) を zip でダウンロードできます。ブログを管理できる人だけが使えます。アカウントの削除画面から、削除されるブログごとに案内します。
- ActivityPub: アカウントの削除で消えるブログについて、配信済みの記事ごとの `Delete(Tombstone)` と、最後に Actor の `Delete` をフォロワーに送ります (プラグインのジョブで 20 件ずつ)。削除後の Actor の URL は 410 Gone と `Tombstone` を返します。プラグインのマイグレーション `0003_account_deletion` を追加。
- 利用規約とプライバシーポリシー。インスタンス管理者がサイト設定 (`/admin/site`) で Markdown で書き、`/terms` と `/privacy` で公開します (記事と同じ Markdown のレンダリングとサニタイズ)。設定したものだけ、フッターと新規登録の画面にリンクが出ます。両方を設定すると、新規登録のボタンが「利用規約とプライバシーポリシーに同意して登録」になります。保存する情報 (メールアドレス、表示名、記事とリビジョン、画像、エージェントの接続と監査ログ、ActivityPub でほかのサーバーに送られる情報、Cookie) と削除の方法をまとめた日本語の雛形を「雛形を挿入」で入れられます。変更は監査ログ (`site.update_legal`) に記録し、編集は Web のセッションからだけできます。
- 紹介サイトのセットアップに、利用規約とプライバシーポリシーの設定の案内を追加。

### Changed

- 承認 (`approvals.approved_by`) を、承認したアカウントが削除されたら NULL にするようにしました (migration 0014)。承認の履歴は残ります。削除されたアカウントが承認した予約公開の記事は承認待ちに戻ります。
- 監査ログ: 削除されたブログの記録は消し、ほかの記録の操作者は NULL になります。削除の記録 (`account.delete`) には件数だけを残し、ユーザー ID・メールアドレス・ハンドルは残しません。
- 新規登録の画面 (`/signup`) を、規約の設定を反映するため静的な生成から動的な描画に変更。
- 設計メモ (docs/design.md 7.4 認証) と README を現在の実装に合わせて書き直しました。未確認アドレスのパスワードログインの扱い、自動ログインしないこと、確認・再設定時のパスキーや連携の破棄、確認済みアドレスが要る操作、表示名の制限、`BOOTSTRAP_TOKEN` の fail-closed、受け入れたリスクを記載しています。

### Upgrade notes

- migration `0014_account_deletion` を適用してからデプロイしてください (`approvals` の作り直しと `reauth_attempts` の追加)。
- migration `0016_legal_pages` を適用してからデプロイしてください。
- `/sitemap.xml`: サイトのトップ、記事のあるブログのトップ、配信済みの記事を載せます。`lastmod` は公開リビジョンの日時、翻訳バージョンは `hreflang` の alternates つきです。猶予時間中・配信を取り消した記事、プレビュー、正規 URL が Zenn にある取り込み記事は載せません。5 万件を超えると `?page=N` に分けた sitemap index を返します (`Cache-Control: public, max-age=3600`)。
- `/robots.txt`: `/dashboard` `/admin` `/preview` `/api` `/mcp` `/oauth` を Disallow し、Sitemap の行を出します (`Cache-Control: public, max-age=86400`)。
- プラグインのポートに任意のメソッド `TranslationPort.listGroups` と `PostMetaPort.externalCanonicalPostIds` を追加 (sitemap が一括で読むため)。i18n と zenn-import が実装しています。

## [0.2.0] - 2026-12-15

### Added

- 投稿エディタに「目次を表示する」の切り替え。オフにすると frontmatter に `toc: false` を保存し、オンに戻すとキーを消します。エディタのプレビューにも目次を表示します。
- 記事ページのブログ名の横に、そのブログの RSS へのリンク。
- AI エージェント (MCP) のレート制限: 接続ごとの 1 分あたりの上限 (ツール呼び出し 60 回・書き込み 10 回。Workers の Rate Limiting バインディング、無ければ KV) と、ユーザーごと (全エージェント合算) の直近 24 時間の上限 (下書きの新規作成 20・レビュー依頼 30・エージェント公開 5・画像アップロード 100・Zenn 取り込み 50 記事)。上限はインスタンス管理者がサイト設定で決め、ブログの管理者はブログ設定でより厳しくできます (0 で禁止)。超過時は `rate_limited` の構造化エラー (`retry_after` 秒つき) または HTTP 429 + `Retry-After` を返し、監査ログ (`agent.rate_limited`) に記録します。「接続中のエージェント」に今日の使用量と上限を表示します。Web 画面での人の操作は対象外です。日次上限はサービス層で数えるので、プラグインのツール (`translate_post` など) や HTTP API からの操作も同じ上限に入り、同時に呼んでも上限を超えません。

### Changed

- PC (1024px 以上) でのコンテンツ幅を、テーマの本文幅の 1.1 倍に広げました (標準テーマで本文 1 行 約 43 字 → 約 48 字)。目次を本文の右に出す幅は 1152px 以上に変更。
- フッターの RSS の表記を「サイト全体の RSS」に変更。
- 紹介サイトに、エージェントのレート制限とセットアップでの Rate Limiting バインディング・migration 0013 の説明を追加。

### Upgrade notes

- migration `0013_agent_rate_limits` を適用してからデプロイしてください。
- `wrangler.jsonc` に Rate Limiting バインディング `MCP_CALL_LIMITER` / `MCP_WRITE_LIMITER` が増えています。`namespace_id` はアカウント内で一意な値にしてください (未設定なら KV で数えます)。

## [0.1.0] - 2026-12-15

最初の公開版です。

### Added

- 執筆と公開: Zenn 互換 Markdown (数式、コードハイライト、メッセージ / アコーディオン、埋め込み)、R2 への画像アップロード、自動保存、追記のみのリビジョンとリビジョン間の差分。
- 承認フロー: 下書き → レビュー依頼 → リビジョン単位の承認 → サイトに公開 → 猶予時間のあとに ActivityPub と RSS へ配信。配信待ちの「今すぐ配信」「配信を取り消す」「非公開に戻す」。
- 公開ページのリビジョン表示 (最終更新、更新履歴、差分) をインスタンス → ブログ → 記事の順に設定。
- AI エージェント連携: `/mcp` の MCP サーバーと OAuth 2.1 (動的クライアント登録 + PKCE)。下書きの作成・更新、修正提案、プレビュー、画像アップロード、レビュー依頼、二重のオプトインによる公開。
- ユーザーと Org: メールアドレスとパスワード (確認済みのアドレスが必要)、GitHub、パスキーでのサインイン。招待制 / 承認制 / 公開の登録方式、インスタンス管理者、Org (owner / admin / editor / author)。
- テーマ: デザイントークン + CSS のテーマ (`theme.json`、zip でインポート / エクスポート)、サイト名・ロゴ・ファビコン・OGP 画像の差し替え、ブログごとのアクセントカラー。
- インスタンスとブログごとの RSS / Atom フィード。
- 記事ごとの OGP 画像 (`apps/ogp`)。
- ネイティブプラグイン (フック、ゲート、ルート、独自テーブル、MCP ツール、Markdown 拡張、設定画面、ジョブ、ポート) と、既定で有効な 3 つのプラグイン:
  - `activitypub`: ブログを ActivityPub の Actor として公開、リモートのブログのフォロー、サーバーをまたいだ Org への掲載と編集の委任。
  - `i18n`: 記事の翻訳バージョン、言語切り替えと `hreflang`、MCP ツール `translate_post`。
  - `zenn-import`: Zenn の記事の取り込み、MCP ツール `import_zenn`。
- フッターと NodeInfo に製品のバージョンを表示。
- 紹介サイト (`apps/site`、https://maiblog.dev)。

[Unreleased]: https://github.com/mAIblog/m-ai-blog/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/mAIblog/m-ai-blog/releases/tag/v0.2.0
[0.1.0]: https://github.com/mAIblog/m-ai-blog/releases/tag/v0.1.0
