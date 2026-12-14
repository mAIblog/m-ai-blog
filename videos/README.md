# videos/ — 紹介・使い方・セットアップ動画

Remotion 4 で `Intro` / `Usage` / `Setup` の 3 本 (1920x1080, 30fps) を作るプロジェクトです。
アプリ本体の pnpm workspace とは独立しています (`videos/pnpm-workspace.yaml` が自分専用のルート。ロックファイルも `videos/pnpm-lock.yaml`)。

## 準備

```sh
cd videos
pnpm install                           # videos/ だけの依存 (アプリ側の workspace とロックファイルには触れない)
pnpm exec playwright install chromium  # 画面収録を使うときだけ (ブラウザ本体のダウンロード)
```

Remotion の描画用 Chrome Headless Shell は初回のレンダリング時に自動でダウンロードされます。

## ディレクトリ

| パス | 内容 | git |
| --- | --- | --- |
| `narration/*.json` | ナレーション原稿 (segment ごと) | 管理 |
| `storyboard/*.json` | segment → scene の対応、収録の開始位置、ズーム・ハイライト、ターミナルの内容 | 管理 |
| `audio/<video>/<id>.wav\|mp3`、`audio/manifest.json` | ナレーション音声と尺 | 管理外 |
| `recordings/<video>/<scene>.webm\|mp4` (+ `.marks.json`) | 画面収録と、その中の操作のタイミング | 管理外 |
| `public/fonts/` | Barlow Condensed (apps/web/public/fonts のコピー、OFL) | 管理 |
| `public/media/` | `pnpm assets` が audio / recordings をリンクして作る。`index.json` もここ | 管理外 |
| `out/` | レンダリング結果と still | 管理外 |
| `.state/` | 収録用のローカル D1 / KV / R2、ビルドのスナップショット、シード結果 | 管理外 |

## コマンド

```sh
pnpm studio          # Remotion Studio でプレビュー
pnpm render:intro    # out/intro.mp4
pnpm render:usage    # out/usage.mp4
pnpm render:setup    # out/setup.mp4
pnpm stills          # 各コンポジションの代表フレームを out/stills/ に PNG で出す (--all で全 segment)
pnpm record          # 画面収録 (下記)
pnpm check           # oxfmt --check + oxlint + tsc + node --test (pnpm fmt で整形)
```

`render:*` と `stills` は先に `pnpm assets` (`scripts/prepare-assets.ts`) を実行し、`public/media/index.json` を作り直します。
短い区間だけ確かめるとき: `pnpm assets && pnpm exec remotion render src/index.ts Usage out/check.mp4 --frames=0-299`。

## 尺の決め方

各 segment の長さ = ナレーションの長さ + 前 0.25 秒 + 後 0.35 秒 (storyboard の `minSec` が下限)。ナレーションの長さは次の順に決まります。

1. `audio/manifest.json` の `durationSec`。形式は `{ "intro": { "intro-01": { "durationSec": 2.1 } } }` か `{ "segments": [{ "id": "intro-01", "durationSec": 2.1 }] }`
2. `audio/<video>/<id>.wav` のヘッダから求めた長さ
3. 推定: 文字数 / 7 + 0.4 秒

音声ファイルがあれば segment の頭から 0.25 秒後に再生します。収録が無い scene はグレーのプレースホルダ (scene 名と期待するファイル名) で描画するので、素材が揃っていなくても最後までレンダリングできます。

## storyboard

`storyboard/<video>.json` の `segments` は原稿と同じ順で、すべての segment id を含みます (`pnpm test` で検査)。

| フィールド | 意味 |
| --- | --- |
| `type` | `title` (ロゴのタイトルカード) / `chapter` (章タイトル) / `recording` (画面収録) / `terminal` (ターミナル再現) / `ending` |
| `scene` | scene 名。recording なら `recordings/<video>/<scene>.*` を使う |
| `source` | 別の動画の収録を使うとき `"usage/editor"` のように指定 |
| `offsetMark`, `offsetSec` | 収録のどこから使うか。`offsetMark` は収録スクリプトが書く `.marks.json` のラベル、`offsetSec` はそこからのずれ (秒)。どちらも無ければ同じ収録の直前の segment の続き |
| `zoom` | `[{ atSec, zoom, x, y }]`。segment 内の時刻 `atSec` に、収録の座標 (1920x1080) `x, y` を中心に `zoom` 倍。キーフレームの手前 0.8 秒で移動する |
| `highlights` | `[{ fromSec, toSec, x, y, w, h, label? }]`。収録座標の矩形を枠で囲み、周りを暗くする |
| `terminal` | `{ title, steps: [{ comment?, cmd?, output?: [], pauseSec? }] }`。コマンドをタイプ表示し、出力を流す。尺に収まらなければ速める |
| `chapter`, `minSec`, `subtitle: false` | 章の見出し、最短の長さ、字幕を消す |

収録を撮り直すとマークの時刻も書き換わるので、`offsetMark` を使っていれば storyboard を直さずに追従します。

## 画面収録 (`pnpm record`)

`record/record.ts` は Playwright で、ローカルの `wrangler dev` (ポート 3000) に対して操作を録画します (1920x1080、マウスカーソルを描画、1 文字ずつゆっくり入力)。

1. `apps/web` を `pnpm build` し、`apps/web/dist` を `videos/.state/app/` にコピー (収録中に他の人がビルドし直しても止まらないように)
2. `videos/.state/wrangler` を persist dir にしてローカル D1 にマイグレーションを適用し、`wrangler dev --port 3000` を起動。開発用の `apps/web/.wrangler` のデータには触れません。`PUBLISH_MODE=queue` で動かすので、承認後の猶予時間が画面に出ます
3. 空のインスタンスで `setup/first-admin` (最初の登録 = 管理者) を収録
4. API でデモデータを投入 (`record/seed.ts`: 管理者、そら・かい・りく、ブログ、各状態の記事、Org、招待、リビジョン表示の上限、猶予 10 分)
5. 各 scene を録画して `recordings/<video>/<scene>.webm` と `.marks.json` に保存。失敗した scene は `<scene>.error.png` を残します

```sh
pnpm record                                   # 全部 (毎回まっさらな状態から)
pnpm record -- --scenes=editor,theme          # 一部だけ
pnpm record -- --skip-build --keep-state --scenes=theme   # 前回のビルドとデータを使い回す
pnpm record -- --speed=2                      # 待ち時間を半分に (動作確認用)
pnpm record -- --list                         # scene の一覧
pnpm record:seed                              # 起動 + シードだけして待機 (手で触るとき。Ctrl+C で終了)
```

アカウントは `record/seed.ts` (パスワード共通 `demo-password-2026`)。ポート 3000 は `BETTER_AUTH_URL` と MCP のリソース URL の前提なので、ほかの開発サーバーは止めてから実行してください。

### MCP の場面

Claude Code の画面そのものは録らず、`record/lib/mcp.ts` の MCP クライアント (動的クライアント登録 + PKCE、Streamable HTTP) が操作し、その結果がブラウザに現れる様子を録ります。

- `mcp-consent`: クライアントが認可 URL を作り、ログイン中のブラウザで同意画面を操作して「許可する」
- `mcp-draft`: `create_draft` → ダッシュボードに AI の下書きが現れる → `request_review`
- `suggestions`: `suggest_edits` → エディタの修正提案を採用
- ターミナルで `claude mcp add` する場面 (usage-17) は `terminal` 型で再現しています

### まだ収録できない scene (TODO)

| scene | 理由 |
| --- | --- |
| `usage/org-offer` | サーバーをまたいだ掲載申請 (Offer/Announce)。2 インスタンス構成 (docs/federation-dev.md) で収録する |
| `usage/edit-grant` | 委任編集グラントの UI が未実装 (Phase 3C) |
| `setup/custom-domain` | Cloudflare ダッシュボードの操作。手で収録して `recordings/setup/custom-domain.mp4` に置く |

これらは今はプレースホルダで描画されます。`--scenes=org-offer` のように名前を指定すると実行を試みます (今は TODO として失敗します)。
