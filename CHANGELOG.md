# Changelog

mAIblog の主な変更を記録します。形式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/)、バージョンは [Semantic Versioning](https://semver.org/lang/ja/) に従います。1.0.0 までは minor の更新でも互換性のない変更が入ることがあります。

## [Unreleased]

### Added

- AI エージェント (MCP) のレート制限: 接続ごとの 1 分あたりの上限 (ツール呼び出し 60 回・書き込み 10 回。Workers の Rate Limiting バインディング、無ければ KV) と、ユーザーごと (全エージェント合算) の直近 24 時間の上限 (下書きの新規作成 20・レビュー依頼 30・エージェント公開 5・画像アップロード 100・Zenn 取り込み 50 記事)。上限はインスタンス管理者がサイト設定で決め、ブログの管理者はブログ設定でより厳しくできます (0 で禁止)。超過時は `rate_limited` の構造化エラー (`retry_after` 秒つき) または HTTP 429 + `Retry-After` を返し、監査ログ (`agent.rate_limited`) に記録します。「接続中のエージェント」に今日の使用量と上限を表示します。Web 画面での人の操作は対象外です。日次上限はサービス層で数えるので、プラグインのツール (`translate_post` など) や HTTP API からの操作も同じ上限に入り、同時に呼んでも上限を超えません。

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

[Unreleased]: https://github.com/mAIblog/m-ai-blog/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/mAIblog/m-ai-blog/releases/tag/v0.1.0
