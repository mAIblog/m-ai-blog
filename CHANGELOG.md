# Changelog

mAIblog の主な変更を記録します。形式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/)、バージョンは [Semantic Versioning](https://semver.org/lang/ja/) に従います。1.0.0 までは minor の更新でも互換性のない変更が入ることがあります。

## [Unreleased]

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
