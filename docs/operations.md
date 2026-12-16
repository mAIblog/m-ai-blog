# 運用: バックアップと復旧

mAIblog インスタンスを運用する人向けの手順書です。Cloudflare の仕様は 2026 年 12 月時点の[公式ドキュメント](https://developers.cloudflare.com/)で確かめたものです。制限や保持期間は変わることがあるので、実行の前にリンク先も確認してください。

> [!WARNING]
> この文書のコマンドの多くは本番のリソースを読み書きします (`--remote` が付く D1 のコマンド、`time-travel restore`、`secret put` など)。とくに `time-travel restore` は本番のデータベースを丸ごと上書きします。実行する前に、対象 (`--env`、データベース名) をもう一度確かめてください。

以下のコマンドは `apps/web` で実行する前提です。例は公式インスタンスの構成 (`wrangler.jsonc` の `env.production`) に合わせて `--env production` を付けています。トップレベルの設定で本番を動かしている場合は外してください。データベース名は `database_name` (既定は `m-ai-blog`)、Worker 名は `name` (公式インスタンスは `maiblog`) です。`CLOUDFLARE_ENV=production pnpm build` の後は、Wrangler がビルドの生成した設定を使い、`--env` を受け付けないことがあります。そのときは `--env` を外して実行してください。

```sh
cd apps/web
```

## 1. 何がどこにあるか

| 置き場所 | バインディング | 中身 | 失ったとき |
| --- | --- | --- | --- |
| D1 | `DB` | ユーザー、ブログ、記事とリビジョン、承認、Org、設定、監査ログ、プラグインのテーブル (ActivityPub のフォロー関係や鍵を含む)、migration の適用記録 (`d1_migrations`) | **すべてを失う**。最優先で守る |
| R2 | `MEDIA` | アップロードした画像 (記事の画像、ロゴ、ファビコン、OGP 画像など) | 記事やサイトの画像が表示されなくなる |
| KV | `KV` | 期限つきの一時的な値 (メール送信の回数、MCP のバースト制限の代替カウンタ、配信の前倒しの確認トークン、アカウント削除の確認トークン、ActivityPub のキャッシュなど) | 新しく作り直せば動く。進行中の確認メールやトークンは無効になる |
| KV | `OAUTH_KV` | AI エージェント (MCP) の OAuth クライアント、許可、トークン | 接続中のエージェントはすべて接続し直しが必要 |
| Queues | `JOBS`、`FEDERATION_QUEUE` | 予約公開、猶予時間のあとの配信、問い合わせの配送、ActivityPub の配信と受信の処理を待つメッセージ | キューの中のメッセージは消える (後述の確認が要る) |
| secrets | — | `BETTER_AUTH_SECRET`、`BOOTSTRAP_TOKEN`、`PREVIEW_SECRET`、`GITHUB_CLIENT_*`、`TURNSTILE_SECRET_KEY` | Cloudflare からは値を読み出せない。控えが無ければ作り直すしかない |

`wrangler.jsonc` (D1 / KV の ID、`vars`、`ratelimits`、`routes`) はリポジトリにあるので、Git が設定の控えになります。

## 2. D1: Time Travel (自動のポイントインタイムリカバリ)

D1 の Time Travel は常に有効で、設定も追加の料金も要りません。過去の任意の時点 (分単位) にデータベースを戻せます。

- **保持期間**: Workers Paid プランは 30 日、Free プランは 7 日。それより前には戻せません ([Limits](https://developers.cloudflare.com/d1/platform/limits/))。
- **復元の回数**: 1 つのデータベースにつき 10 分に 10 回まで。
- 復元は**データベース全体の上書き**です。実行中のクエリとトランザクションは取り消され、クライアントにはエラーが返ります。テーブル単位では戻せません。
- 復元しても古いブックマークは消えないので、復元を取り消す (さらに別の時点に戻す) こともできます。
- `wrangler d1 info m-ai-blog` の `version` が `production` のデータベースが対象です (今の D1 はこちら)。

参考: [Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/)

### ブックマークを記録する

ブックマークはデータベースのある時点を表す文字列です。作業の前に今のブックマークを記録しておくと、確実にその時点へ戻せます。

```sh
pnpm exec wrangler d1 time-travel info m-ai-blog --env production
# ⚠️ The current bookmark is '00000085-0000024c-00004c6d-...'
```

過去の時刻のブックマークも調べられます (Unix 時刻、または `2026-12-16T09:00:00+09:00` のような形式)。

```sh
pnpm exec wrangler d1 time-travel info m-ai-blog --env production --timestamp="2026-12-16T09:00:00+09:00"
```

- アプリが書き込んでいなくても、Cloudflare 側の保守でブックマークが進むことがあります。ブックマークが変わっても、データが変わったとは限りません。
- 記録したブックマークは、作業記録 (Issue、PR、運用メモ) に日時と一緒に残してください。

### 復元する

```sh
# ブックマークを指定して戻す (おすすめ)
pnpm exec wrangler d1 time-travel restore m-ai-blog --env production --bookmark=<記録したブックマーク>

# 時刻を指定して戻す
pnpm exec wrangler d1 time-travel restore m-ai-blog --env production --timestamp=<UNIX 時刻>
```

復元が終わると、**復元する直前のブックマーク**が表示されます (`To undo this operation, you can restore to the previous bookmark: ...`)。間違えたときにそこへ戻せるよう、必ず控えてください。

### 復元したあとに確かめること

D1 だけが過去に戻り、R2・KV・Queues・ほかのサーバーはそのままです。次のずれが起こりえます。

- **R2**: 復元の時点より後にアップロードした画像は R2 に残ったまま (どこからも参照されない) になります。逆に、その後に削除した画像 (アカウントの削除などで消えたもの) は戻らないので、復元した記事から参照されていても表示されません。
- **Queues**: 復元の時点より後に積まれた予約公開や配信のメッセージが残っていると、戻した記事に対して処理が動くことがあります。予約公開・配信待ちの記事の状態をダッシュボードで確かめてください。
- **ActivityPub**: 復元の時点より後にほかのサーバーへ送った記事や削除の通知は取り消せません。フォロー関係も、ほかのサーバー側とずれることがあります。
- **ログイン**: 復元の時点より後に作られたアカウントやセッションは消えます。

## 3. D1: `wrangler d1 export` による定期エクスポート

Time Travel の保持期間 (最大 30 日) より長く残したいときや、Cloudflare のアカウントの外に控えを置きたいときは、SQL ファイルとしてエクスポートします。

```sh
pnpm exec wrangler d1 export m-ai-blog --env production --remote --output=./backup/m-ai-blog-$(date +%Y%m%d-%H%M).sql
```

- `--no-data` でスキーマだけ、`--no-schema` でデータだけ、`--table=<名前>` で特定のテーブルだけを書き出せます。
- **エクスポートの実行中は、ほかのデータベースへのリクエストが待たされます**。アクセスの少ない時間に実行してください。
- 仮想テーブル (FTS5 など) があるデータベースはエクスポートできません。mAIblog のスキーマには今のところ仮想テーブルはありません (追加するときはこの手順を見直すこと)。
- 書き出した SQL には、メールアドレス、パスワードのハッシュ、下書き、監査ログなどの個人情報が含まれます。暗号化して保管し、見られる人を限り、プライバシーポリシーに書いた保持期間 (雛形では「最大 30 日はバックアップに残る」) と食い違わないよう、古いものは消してください。保持期間を延ばすなら、プライバシーポリシーも合わせて書き換えます。

参考: [Import and export data](https://developers.cloudflare.com/d1/best-practices/import-export-data/)、[Wrangler の d1 コマンド](https://developers.cloudflare.com/workers/wrangler/commands/d1/)

### 定期的に実行するには

どれかを選びます。どの方法でも、Cloudflare の API トークンは **Account > D1 > Edit** の権限を持つ専用のものを作り、ほかの用途と共用しないでください。

- **手元の cron / launchd**: 上のコマンドを日次で実行し、出力を暗号化して別の場所 (外部のストレージなど) にコピーします。`CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を環境変数で渡します。
- **GitHub Actions のスケジュール実行**: リポジトリの Actions シークレットに API トークンを入れて実行し、成果物は暗号化してから保存します (Actions の artifact は公開リポジトリでも権限のある人しか取れませんが、個人情報を平文で置かないこと)。
- **Cloudflare Workflows で R2 に保存**: D1 の REST API でエクスポートを始め、できた SQL を R2 のバックアップ用バケットに保存する Workflow をスケジュールで動かします。公式の例: [Export and save D1 database](https://developers.cloudflare.com/workflows/examples/backup-d1/)。バックアップ用のバケットは `MEDIA` とは別にしてください。

### エクスポートから戻す

エクスポートは Time Travel と違い、既存のデータベースに上書きするより、**新しいデータベースに読み込んで切り替える**ほうが安全です。

```sh
pnpm exec wrangler d1 create m-ai-blog-restore
pnpm exec wrangler d1 execute m-ai-blog-restore --remote --file=./backup/m-ai-blog-YYYYMMDD-HHMM.sql
```

1. 読み込みが終わったら、`wrangler.jsonc` (`env.production` を使うならそちら) の `d1_databases` の `database_id` と `database_name` を新しいものに書き換えて、デプロイし直します。
2. エクスポートには `d1_migrations` も含まれるので、migration の適用状況も一緒に戻ります。エクスポートより後の migration があれば `wrangler d1 migrations apply DB --remote` で適用します。
3. `d1 execute --file` で読み込めるファイルは 5 GiB まで。大きいときは分割します。`cannot start a transaction within a transaction` が出たら、SQL から `BEGIN TRANSACTION` と `COMMIT` を取り除きます。
4. 古いデータベースは、新しいほうで問題が無いと確かめるまで消さないでください。

## 4. R2 (画像) のバックアップ

R2 には D1 の Time Travel にあたる自動のバックアップはありません。必要に応じて次の方法を組み合わせます。

| 方法 | 向いている用途 | 注意 |
| --- | --- | --- |
| **rclone で別の場所にコピー** | 定期的なフルバックアップ。別の R2 バケット、別のクラウド、手元のディスクへ | R2 の S3 互換 API のトークン (バックアップ元は読み取り専用で足りる) を作る。`rclone copy` は削除を伝えない、`rclone sync` は削除も反映する (誤削除まで同期されるので、バックアップには `copy` かバージョン付きの保存先がよい)。[rclone の例](https://developers.cloudflare.com/r2/examples/rclone/) |
| **ブログのエクスポート API** | ブログ単位の控え (記事の Markdown と画像) | 後述。インスタンス全体の復旧には使えない |
| **Super Slurper** | ほかのクラウド (S3 互換など) に置いたバックアップを、新しい R2 バケットへ戻すとき | 移行用の機能で、元のバケットは消さない。1 TB を超えるオブジェクトはコピーされない。[Super Slurper](https://developers.cloudflare.com/r2/data-migration/super-slurper/) |
| **バケットロック** | 一定期間、削除と上書きを禁止する | **`MEDIA` 自体には使わないこと**。mAIblog はアカウントの削除や画像の差し替えで R2 のオブジェクトを消すので、ロックするとその処理が失敗する。バックアップ用のバケット側に使う。[Bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/) |

rclone の例 (`r2` は rclone の設定で作ったリモート名):

```sh
rclone copy r2:m-ai-blog-media ./backup/media/ --checksum
```

戻すときは逆向きにコピーします (`rclone copy ./backup/media/ r2:m-ai-blog-media`)。D1 を過去に戻したときは、その時点の画像がそろっているバックアップを選んでください。

## 5. ブログのエクスポート API (`/api/blogs/:id/export`)

`GET /api/blogs/<blogId>/export` は、ブログの記事 (Markdown。公開中の版と編集中の版が違えば両方)、画像、メタデータ (`export.json`) を zip で返します。

- ブログを管理できる人が、**Web のセッション** (ブラウザでログインした状態) で使います。MCP や OAuth のトークンでは使えません。アカウントの削除画面からも、削除されるブログごとに案内しています。
- 著者が自分で控えを取る手段、インスタンスを移るときの持ち出し用です。ユーザー、フォロワー、監査ログ、設定は含まれず、zip を読み込んで戻す機能もありません。インスタンス全体のバックアップは D1 と R2 で取ってください。

## 6. KV・Queues・secrets を作り直す

リソースを消してしまったとき、別のアカウントに移すときの手順です。名前は `wrangler.jsonc` に合わせます。

### KV

```sh
pnpm exec wrangler kv namespace create KV         # → 表示された id を wrangler.jsonc の KV に
pnpm exec wrangler kv namespace create OAUTH_KV   # → id を OAUTH_KV に
```

`wrangler.jsonc` の `kv_namespaces` (`env.production` を使うならそちら) の `id` を書き換えて、デプロイし直します。中身を戻す必要はありません (`KV` は期限つきの値だけ)。`OAUTH_KV` を作り直すと、AI エージェントはすべて接続し直しになります (Claude Code なら `/mcp` から Authenticate し直す)。

### Queues

```sh
pnpm exec wrangler queues create m-ai-blog-jobs
pnpm exec wrangler queues create m-ai-blog-federation   # 名前に "federation" を含めること
```

名前が同じなら `wrangler.jsonc` は変えずに、デプロイし直してコンシューマを付け直します。消えたキューにあったメッセージは戻らないので、作り直したあとは次を確かめます。

- **予約公開・配信待ちの記事**: ダッシュボードで状態を見て、配信待ちのまま進まない記事は「今すぐ配信」で配信するか、「非公開に戻す」から承認し直します。
- **問い合わせ**: 配送待ちだった問い合わせは届きません (内容は D1 に保存していないので取り戻せません)。
- **ActivityPub**: 送りそびれた配信は自動では送り直されません。

### secrets

値は Cloudflare から読み出せません (`wrangler secret list` で見えるのは名前だけ)。パスワードマネージャーなど、リポジトリの外に控えを置いてください。作り直すときは `wrangler secret put <名前> --env production` で登録します。

| secret | 必須 | 変わったとき・失ったときの影響 |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | 必須 | すべてのログインが切れる。`PREVIEW_SECRET` が無ければプレビュー URL も無効になる。Better Auth がこの値で暗号化・署名したデータも使えなくなるので、**必ず元の値の控えから戻す** |
| `BOOTSTRAP_TOKEN` | 必須 (管理者ができるまで) | 管理者ができたあとは使われない |
| `PREVIEW_SECRET` | 任意 | 発行済みのプレビュー URL が無効になる |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | 任意 | GitHub OAuth App から取り直せる |
| `TURNSTILE_SECRET_KEY` | 任意 | Turnstile のウィジェットから取り直せる |

`EMAIL` (Email Sending) と `ratelimits` は `wrangler.jsonc` の設定だけで、作り直すリソースはありません (Email Sending の送信ドメインの登録は、アカウントを移るときにやり直します)。

## 7. migration を適用する前に

D1 の migration は本番のスキーマを変え、Worker のデプロイとは別に適用されます。毎回この順で進めます。

1. **リリースノートを読む**: `CHANGELOG.md` の Upgrade notes に、適用する migration と順番、デプロイとの前後関係が書いてあります。
2. **ローカルで試す**: `pnpm db:migrate:local` で適用し、`pnpm dev` で動作を確かめます。
3. **未適用の migration を確かめる**:

   ```sh
   pnpm exec wrangler d1 migrations list DB --env production --remote
   ```

4. **ブックマークを記録する**: `wrangler d1 time-travel info m-ai-blog --env production` の出力を、日時と一緒に控えます。大きな変更の前は `wrangler d1 export` も取っておきます。
5. **適用する** (本番のスキーマが変わります):

   ```sh
   pnpm exec wrangler d1 migrations apply DB --env production --remote
   ```

6. **ビルドしてデプロイする**: `CLOUDFLARE_ENV=production pnpm build` → `pnpm exec wrangler deploy` (トップレベルの設定なら `pnpm build` → `pnpm exec wrangler deploy`。README の「本番デプロイ」)。
7. **確かめる**: トップ、記事ページ、ダッシュボード、ログインを開き、Workers のログ (`pnpm exec wrangler tail <Worker 名>`) にエラーが出ていないかを見ます。

うまくいかなかったときは、まず Worker を前のバージョンに戻し (`pnpm exec wrangler rollback --name <Worker 名>`、またはダッシュボードの Deployments)、それでも直らなければ 4. のブックマークに D1 を復元します。**スキーマだけ戻してコードが新しいまま、またはその逆**にならないよう、両方をそろえてください。

## 8. 障害時のチェックリスト

### まず状況をつかむ

- [ ] 何が起きているか (全ページが落ちている / 一部の機能 / 配信だけ / ログインだけ) と、いつからかを書き留める。
- [ ] [Cloudflare Status](https://www.cloudflarestatus.com/) で、Workers・D1・R2・KV・Queues に障害が出ていないか。
- [ ] `pnpm exec wrangler tail <Worker 名>` か、ダッシュボードの Workers のログでエラーを見る。
- [ ] 直前にデプロイ・migration・設定 (`vars`、secret、ドメイン) の変更をしたか。したならその時刻。

### 直前の変更が原因のとき

- [ ] Worker を前のバージョンに戻す (`pnpm exec wrangler rollback --name <Worker 名>`)。
- [ ] migration が原因なら、記録したブックマークに D1 を復元する (2. の「復元したあとに確かめること」も見る)。
- [ ] secret を変えたなら、控えの値に戻す。

### データが壊れた・消えたとき

- [ ] **それ以上書き込まれないようにする**: 登録方式を招待制にする、エージェントの公開ポリシーを止めるなど。必要なら Worker を一時的に止める。
- [ ] いつの時点に戻すかを決め、`wrangler d1 time-travel info --timestamp=...` でブックマークを確かめる。
- [ ] 今のブックマークを控えてから復元する (やり直せるように)。
- [ ] 画像が欠けていれば、R2 のバックアップから戻す。
- [ ] 予約公開・配信待ちの記事、問い合わせ、AI エージェントの接続を確かめる。

### 外部への影響があったとき

- [ ] 公開してはいけない記事が配信された: 記事を非公開にする (ほかのサーバーに削除の通知が送られる)。相手のサーバーで消えるかは保証できない。
- [ ] 秘密 (secret、API トークン、`BOOTSTRAP_TOKEN`) が漏れた: すぐに新しい値に変える。`BETTER_AUTH_SECRET` を変えると全員のログインが切れる。AI エージェントのトークンなら、ダッシュボードの「接続中のエージェント」から取り消す。
- [ ] 個人情報が漏れた可能性がある: 範囲を記録し、法令 (日本なら個人情報保護法) に沿って、利用者と必要な機関への連絡を検討する。

### 終わったら

- [ ] 時系列、原因、対応、再発防止を記録する。
- [ ] この手順書で足りなかったところを直す。

## 9. アクセス解析 (Cloudflare Web Analytics、任意)

var `CF_WEB_ANALYTICS_TOKEN` にサイトトークンを設定すると、ブログの公開ページ (トップ、ブログ、記事、規約、問い合わせなど) に Cloudflare Web Analytics のビーコンを入れます。未設定なら何も出しません。Cookie は使いません。

- **入れないページ**: プレビュー (`/preview/...`、URL のトークンで未公開の版が開けるため)、ダッシュボード・管理画面・アカウント・マイページ (運営者や著者の作業画面で、読者の数字に混ざるため)、ログイン・登録・パスワード再設定 (URL に一度きりのトークンが入ることがあるため)。
- **トークンの取り方**: Cloudflare のダッシュボードの Web Analytics で「Add a site」を選び、ブログのホスト名 (例: `blog.example.com`) を登録します。「Manage site」に表示される JS スニペットの `data-cf-beacon='{"token": "..."}'` の値がサイトトークンです。トークンはページに出る公開の値なので、secret ではなく `vars` に書きます。
- **自動の埋め込みは使わない**: Cloudflare にプロキシされているドメインでは、サイトを追加すると既定で「自動の設定」(Cloudflare がすべてのページにスクリプトを差し込む) になります。これではダッシュボードやプレビューにも入ってしまい、Free プランでは対象のページを絞るルールも使えません。「Manage site」で **Enable with JS Snippet installation** (手動の埋め込み) に切り替えてから、トークンを `vars` に設定してください。
- **CSP**: mAIblog が出している CSP は `frame-ancestors` だけで、スクリプトの読み込みは制限していません。独自に `script-src` / `connect-src` を加えるときは `https://static.cloudflareinsights.com` (スクリプト) と `https://cloudflareinsights.com` (計測の送信先) を許可してください。
- **SRI**: 手動の埋め込みのビーコンはバージョンが固定されないため、`integrity` 属性は付けられません (Cloudflare の FAQ による)。
- **紹介サイト** (`apps/site`): ビルド時の環境変数 `VITE_CF_WEB_ANALYTICS_TOKEN` を設定すると、全ページにビーコンを入れます。ブログとは別のホスト名なので、Web Analytics には別のサイトとして登録します。
- プライバシーポリシーの雛形には「アクセス解析」の節があります。使わない場合は節を消し、使う場合は残してください。

参考: [Web Analytics の始め方](https://developers.cloudflare.com/web-analytics/get-started/)、[FAQ (CSP、SRI)](https://developers.cloudflare.com/web-analytics/faq/)
