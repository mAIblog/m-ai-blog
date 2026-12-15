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
pnpm bgm             # audio/bgm/<video>.wav を合成 (オリジナル BGM、約 -16 LUFS)
pnpm check           # oxfmt --check + oxlint + tsc + node --test (pnpm fmt で整形)
```

`render:*` はレンダリング後に `scripts/loudnorm.ts` で音声を約 -16 LUFS (true peak -1.5 dBTP) に揃えます。BGM (`audio/bgm/<video>.wav`、`pnpm bgm` で生成) はナレーション中は約 -20 dB、無音部分では約 -9 dB で流れ、頭と終わりでフェードします (`src/lib/bgm.ts`)。`--props '{"bgm":false}'` で BGM なしのレンダリングもできます。ナレーションの各区間に `caption` があれば、字幕は `text` (読み上げ) の代わりにそれを表示します。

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
| `type` | `title` (ロゴのタイトルカード) / `chapter` (章タイトル) / `recording` (画面収録) / `terminal` (ターミナル再現) / `diagram` (図) / `ending` |
| `scene` | scene 名。recording なら `recordings/<video>/<scene>.*` を使う |
| `source` | 別の動画の収録を使うとき `"usage/editor"` のように指定 |
| `offsetMark`, `offsetSec` | 収録のどこから使うか。`offsetMark` は収録スクリプトが書く `.marks.json` のラベル、`offsetSec` はそこからのずれ (秒)。どちらも無ければ同じ収録の直前の segment の続き |
| `zoom` | `[{ atSec, zoom, x, y }]`。segment 内の時刻 `atSec` に、収録の座標 (1920x1080) `x, y` を中心に `zoom` 倍。キーフレームの手前 0.8 秒で移動する |
| `highlights` | `[{ fromSec, toSec, x, y, w, h, label? }]`。収録座標の矩形を枠で囲み、周りを暗くする。`x, y, w, h` の代わりに `box: "<名前>"` で、収録スクリプトが書く `.boxes.json` の要素の位置を使える (zoom も同じ) |
| `terminal` | `{ title, steps: [{ comment?, cmd?, output?: [], pauseSec? }] }`。コマンドをタイプ表示し、出力を流す。尺に収まらなければ速める |
| `chapter`, `minSec`, `subtitle: false` | 章の見出し、最短の長さ (ナレーションより長く画面を見せたいとき。字幕はナレーションの長さで送ります)、字幕を消す |
| `playbackRate` | 収録を速く (遅く) 再生する倍率 |
| `highlights[].mark`, `zoom[].mark` | 時刻をそのマークからの秒数で書く (再生倍率も反映) |
| `diagram` | `type: "diagram"` で描く図 (今は `custom-domain`) |

収録を撮り直すとマークの時刻も書き換わるので、`offsetMark` を使っていれば storyboard を直さずに追従します。

## 画面収録 (`pnpm record`)

`record/record.ts` は Playwright で、ローカルの `wrangler dev` (ポート 3000) に対して操作を録画します (1920x1080、マウスカーソルを描画、1 文字ずつゆっくり入力)。

1. `apps/web` を `pnpm build` し、`apps/web/dist` を `videos/.state/app/` にコピー (収録中に他の人がビルドし直しても止まらないように)
2. `videos/.state/wrangler` を persist dir にしてローカル D1 にマイグレーションを適用し、`wrangler dev --port 3000` を起動。開発用の `apps/web/.wrangler` のデータには触れません。`PUBLISH_MODE=queue` で動かすので、承認後の猶予時間が画面に出ます
3. 空のインスタンスで `setup/first-admin` (最初の登録 = 管理者) を収録
4. API でデモデータを投入 (`record/seed.ts`: 管理者、そら・かい・りく、ブログ、各状態の記事、Org、招待、リビジョン表示の上限、猶予 10 分)
5. 各 scene を録画して `recordings/<video>/<scene>.webm` と `.marks.json` に保存。失敗した scene は `<scene>.error.png` を残します

`window.confirm` などブラウザのダイアログはページの録画に映りません。`usage/publish-now` の「今すぐ公開」の確認は、アプリと同じ文言で Chrome 風の見た目をページ上に描いて (`showConfirm`) カーソルで OK を押し、そのあと本物のダイアログを承認しています。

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

### サーバーをまたぐ場面 (`usage/org-offer`, `usage/edit-grant`)

docs/federation-dev.md と同じ 2 インスタンス構成で録ります。これらの場面が最初に必要としたときに、2 台目 (「となりの mAIblog」、ポート 3001、状態は `.state/wrangler-peer`) を同じビルドから起動し、管理者の `ren@example.com` と Org `@cloudclub` を用意します。どちらのインスタンスも `FEDERATION_ALLOW_PRIVATE_ADDRESS=true` (開発専用) で動かします。

- `org-offer`: 3000 の sora が記事の掲載を `@cloudclub@localhost:3001` に申請 → 3001 の ren が承認 → 3001 の Org ページに並ぶ
- `edit-grant`: sora が編集を委任 → ren が 3001 から本文を書き換えて保存 → 3000 のリビジョンに「委任: localhost:3001」 → sora が取り消す

Cookie はポートを区別しないので、1 つのブラウザの中でセッションを差し替えて両方を録ります (録画はページの中だけなので URL バーは映りません)。起動済みの 2 台目を使うときは `--peer-origin=http://localhost:3001`。

`setup/custom-domain` は実際のドメインが無いので録画せず、`type: "diagram"` の簡略図 (`src/components/CustomDomainDiagram.tsx`: ダッシュボードの操作の流れと、`BETTER_AUTH_URL` の変更・再デプロイ) で描きます。
