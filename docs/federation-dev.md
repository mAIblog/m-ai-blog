# ローカルで連合 (ActivityPub) を試す

ActivityPub プラグイン (`plugins/activitypub`) を、ローカルの `wrangler dev` 2 インスタンスで相互に連合させる手順です。
Cloudflare へのデプロイもリモートのリソースも使いません。

## 仕組み

- インスタンス A: `http://localhost:3000`、インスタンス B: `http://localhost:3001`。
- それぞれ別の永続化ディレクトリ (`--persist-to`) を使うので、D1 / KV / R2 / Queue は完全に分かれます。
- `BETTER_AUTH_URL` がそのインスタンスの公開オリジン (Actor の URL の元) になります。必ずポートに合わせます。
- `FEDERATION_ALLOW_PRIVATE_ADDRESS=true` は**開発専用**のフラグです。これを付けたときだけ:
  - Fedify が localhost などプライベートアドレスへ HTTP で配送・取得します。
  - `@user@localhost:3001` 形式のハンドルを http の WebFinger で解決します (WebFinger は本来 https 固定)。
  - 相手の NodeInfo (同じソフトウェアかどうかの判定) を http で直接取りに行きます。

  本番では設定しないでください (SSRF 対策が外れます)。
- 配送と受信処理は Queue (`FEDERATION_QUEUE` = `m-ai-blog-federation`) 経由です。ローカルでは miniflare が同じプロセス内で配ります。

## 準備

```sh
pnpm install
pnpm build                      # apps/web を waku build (dist/ を wrangler dev が読む)
cd apps/web
cp .dev.vars.example .dev.vars  # 未作成なら。BETTER_AUTH_SECRET を設定

# インスタンスごとにローカル D1 を作る
pnpm exec wrangler d1 migrations apply DB --local --persist-to .wrangler/fed-a
pnpm exec wrangler d1 migrations apply DB --local --persist-to .wrangler/fed-b
```

コードを変えたら `pnpm build` をやり直して両方を再起動します。

## 起動

ターミナルを 2 つ使います (どちらも `apps/web` で実行)。

```sh
# A
pnpm exec wrangler dev --port 3000 --inspector-port 9240 --persist-to .wrangler/fed-a \
  --var BETTER_AUTH_URL:http://localhost:3000 --var FEDERATION_ALLOW_PRIVATE_ADDRESS:true

# B
pnpm exec wrangler dev --port 3001 --inspector-port 9241 --persist-to .wrangler/fed-b \
  --var BETTER_AUTH_URL:http://localhost:3001 --var FEDERATION_ALLOW_PRIVATE_ADDRESS:true
```

## 確認の流れ

Cookie はポートを区別しません (`localhost:3000` と `localhost:3001` で共有されます)。
ブラウザで試すときは A と B を別のプロファイル (または片方をプライベートウィンドウ) で開いてください。

1. A で `alice`、B で `bob` をサインアップ (最初のユーザーが管理者になります) し、ダッシュボードでそれぞれブログを作る。
   リモートをフォローするには自分のブログ (= Actor) が必要です。
2. B の `/me` (マイページ) の「フォローするブログ」に `@alice@localhost:3000` を入れてフォロー。
   A の `/me` で `http://localhost:3001/@bob` (URL でも可) をフォロー。
3. 数秒後に再読み込みすると、両方の「フォロー中」が承認済みになり、「フォロワー」に相手が並びます。
   相手が同じソフトウェアなら `mAIblog` バッジが付きます (NodeInfo の `software.name = maiblog`)。
4. A で記事を書いて公開 (レビュー依頼 → 承認)。B の `/me` のタイムラインに届きます (`Create(Article)`)。
5. A で記事を編集してもう一度公開。集約時間 (既定 180 秒、`/admin/plugins` で変更可。試すときは 5 秒程度に) の後、
   B のタイムラインの同じ項目が新しい内容に変わり「更新」バッジが付きます (`Update(Article)`)。
   集約時間内に何度更新しても、配られるのは最後のリビジョンだけです。
6. A で公開を取り下げると B のタイムラインから消えます (`Delete(Tombstone)`)。

### HTTP で確かめる

```sh
# WebFinger / NodeInfo / Actor / 記事 (content negotiation)
ax 'http://localhost:3000/.well-known/webfinger?resource=acct:alice@localhost:3000'
ax http://localhost:3000/nodeinfo/2.1
ax http://localhost:3000/@alice -H 'Accept: application/activity+json'
ax http://localhost:3000/@alice/<slug> -H 'Accept: application/activity+json'
```

API だけで流す場合 (Cookie はインスタンスごとに別に持つ):

| 操作 | リクエスト |
| --- | --- |
| サインアップ | `POST /api/auth/sign-up/email` `{name,email,password}` (`Origin` ヘッダーが必要) |
| ブログ作成 | `POST /api/blogs` `{kind:"user",handle,displayName,title}` |
| フォロー | `POST /api/follows` `{target:"@alice@localhost:3000"}` |
| フォロー一覧 / フォロワー | `GET /api/follows` / `GET /api/me/followers` |
| 下書き → 公開 | `POST /api/posts` → `POST /api/posts/:id/review` → `POST /api/posts/:id/approve` (`{revisionId}`) |
| 更新 | `PATCH /api/posts/:id` `{baseRevisionId,...}` → review → approve |
| タイムライン | `GET /api/me/timeline` |
| 集約時間の変更 | `PUT /api/instance/plugins/activitypub` `{settings:{updateDebounceSeconds:5}}` |
| 承認制 / ブロック (ブログ単位) | `PUT /api/plugins/activitypub/blogs/:blogId/settings` `{manuallyApprovesFollowers,blocked}` |

## Org への掲載と編集の委任 (design §7.1 - §7.3)

フォローに加えて、サーバーをまたいだ「Org への掲載」と「編集の委任」を同じ 2 インスタンスで試せます。
A (`localhost:3000`) が著者のサーバー、B (`localhost:3001`) が Org のサーバーです。

### やり取りされるもの

| 操作 | アクティビティ / リクエスト |
| --- | --- |
| A の著者が記事の掲載を申請 | `Offer{object: Article, target: Org}` (A → B の Org の inbox) |
| B の編集者が掲載 / 見送り | `Accept{Offer}` + `Announce{object: Article, audience: Org}` (FEP-1b12) / `Reject{Offer}` |
| A が記事を更新 / 削除 | `Update` / `Delete` を掲載先の Org にも配送。B は複製を更新し `Announce{Update}` をフォロワーへ、削除なら `Undo{Announce}` |
| B が掲載を取り下げ / A が申請を取り下げ | `Undo{Announce}` / `Undo{Offer}` |
| A の著者が編集を委任 / 取り消し | `Offer{object: <A>/ap/grants/<id>}` / `Undo{Offer}`。B は grant の文書 (`EditGrant`) を A から取得して保存 |
| B のメンバーが委任で編集 | B のサーバーがメンバー本人の Actor 鍵で HTTP Signature を付け、A の `/api/federated/posts/:id` を呼ぶ |

委任編集 API (A 側、`plugins/activitypub/src/routes-syndication.ts`):

- `GET /api/federated/posts/:id` / `PUT …/draft` / `POST …/suggestions` / `POST …/review` / `POST …/publish`
- ヘッダー `Mai-Org-Actor: <Org の Actor URI>` で、どの Org のメンバーとして来たかを名乗る。
- 署名は draft-cavage (Fedify `verifyRequest`)。`(request-target)` `host` `date` `mai-org-actor`、本文があれば `digest`、
  `If-Match` があればそれも署名対象に含まれていなければ 401。`Date` は ±5 分。
- 書き込みは `If-Match: "<head の revision id>"` が必須 (無ければ 428、古ければ 409)。同じリクエストの再送は 409 になり、リビジョンは増えません。
- 署名者が Org のメンバーかどうかは、B が公開する `<Org の Actor URI>/members` (OrderedCollection、同じソフトウェア同士の取り決め) で確かめます。
  結果は `/admin/plugins` の「Org メンバー一覧のキャッシュ (秒)」(既定 300) だけ保持されるので、外されたメンバーは最長その時間だけ通ります。
- 認可は `packages/core/src/delegation/authorize.ts` の純粋関数 `authorizeDelegatedEdit(grant, request)`。
  拒否は 403 + `details.reason` (`grant_revoked` / `grant_expired` / `not_org_member` / `member_not_allowed` / `operation_not_granted` / `grant_mismatch` / `grantor_lacks_permission`)。
  委任は付与者の権限を借りるものなので、付与者が現在も active で、そのブログの approve 権限を持つことをリクエストのたびに確認します
  (降格・脱退・停止後は `grantor_lacks_permission`、A の一覧では「無効」。権限が戻れば再び有効)。
- 委任 API への外向き fetch は `ApRuntime.fetch` (env `FEDERATION_EGRESS` で差し替え可能) を通ります。Workers では外向き fetch がプライベートアドレスに届かない前提で
  `validatePublicUrl` の後の DNS rebinding を許容しています。Node / Vercel などのアダプタでは、接続先 IP を検証する fetcher を `FEDERATION_EGRESS` に渡してください。
- 委任編集は A の承認フローに乗ります。`publish` を任されていなければレビュー依頼までです。
- 監査ログ (`audit_log`) に、署名した Actor (`actor_uri`)、grant (`grant_id`)、リビジョン、Org (`metadata.orgActorUri`) が残ります。
  リビジョンの作成者は B のメンバーの Actor (`revisions.author_actor_uri`) です。

B から A の API を呼ぶ前には毎回、接続先が「grant を出した Actor と同じオリジンの `/api/federated/posts/<id>`」であること、
https であること、公開アドレスであること (Fedify の `validatePublicUrl`) を確かめ、リダイレクトには従いません。
`FEDERATION_ALLOW_PRIVATE_ADDRESS=true` のときだけ http とプライベートアドレスを許します (オリジンとパスの確認は残ります)。

### 確認の流れ

準備と起動は上と同じです (フォローは不要)。B の `bob` は個人ブログ (委任編集の署名に使う Actor) と Org を作っておきます。

1. A の `alice` で記事を公開する。記事の「連携・委任」タブ (`/dashboard/posts/<id>/syndication`) で
   `@team@localhost:3001` に掲載を申請する。
2. B の `bob` のダッシュボードに通知が届く。Org のブログ →「ほかのサーバーとの連携」(`/dashboard/blogs/<blogId>/federation`) が承認画面。
   「掲載する」を押すと A 側の表示が「掲載中」になり、A の記事ページにブースト数が出ます。
3. B の `/@team` の「ほかのサーバーから掲載」に記事が並ぶ。複製ページ (`/@team/remote/<id>`) は `rel=canonical` が A の記事を指します。
4. A で記事を更新して再公開すると (集約時間の後)、B の複製も新しい内容になります。A で公開を取り下げると B の掲載も消えます。
5. A の「連携・委任」タブで `@team@localhost:3001` に「編集」を委任する。
6. B の承認画面の「編集を任された記事」から委任編集画面 (`/dashboard/remote/<grantId>`) を開き、本文を変えて保存する。
   A の「リビジョン」タブに新しいリビジョンが「委任: localhost:3001」付きで現れ、公開中のリビジョンはそのままです。
   B から「レビューを依頼」すると A は承認待ちになります。
7. A で委任を「取り消す」と、B からの次の保存は 403 (`grant_revoked`) になり、B の画面も「取り消し済み」になります。

API だけで流す場合 (どれも `/api/plugins/activitypub` の下、Cookie のセッションが必要):

| 側 | 操作 | リクエスト |
| --- | --- | --- |
| A | 申請 / 一覧 / 取り下げ | `POST /posts/:postId/placements` `{org}` / `GET /posts/:postId/syndication` / `DELETE /placements/:id` |
| A | 委任 / 取り消し | `POST /posts/:postId/grants` `{org,operations,expiresInDays,allowedMembers?}` / `DELETE /grants/:id` |
| B | 申請の一覧 / 掲載 / 見送り / 取り下げ | `GET /blogs/:blogId/submissions` / `POST /submissions/:id/accept` / `…/reject` / `DELETE /submissions/:id` |
| B | 委任の一覧 / 記事を開く | `GET /remote-grants?blogId=` / `GET /remote-grants/:id` |
| B | 保存 / 提案 / レビュー依頼 / 公開 | `PUT /remote-grants/:id/draft` `{baseRevisionId,title,bodyMd}` / `POST …/suggestions` / `…/review` / `…/publish` `{revisionId}` |
| B | 委任を返上 | `DELETE /remote-grants/:id` |

B 側の MCP ツール (Org のブログへのアクセスを許可した接続で使えます): `list_remote_grants` / `get_remote_post` / `update_remote_draft`。

ポート 3000 / 3001 がふさがっているときは、ポートと `BETTER_AUTH_URL` をそろえて別の番号にすれば同じように動きます。
ほかの作業が `pnpm build` で `dist/` を書き換えると起動中の `wrangler dev` が巻き込まれるので、
その場合は `dist/server` と `dist/public` を別の場所に写して `wrangler dev -c <写し>/server/wrangler.json` で起動します。

## うまくいかないとき

- フォローが「承認待ち」のまま: 相手側のログに `POST /users/<id>/inbox 202` と `QUEUE m-ai-blog-federation` が出ているか確認します。
  出ていなければ `BETTER_AUTH_URL` とポートの不一致、または `FEDERATION_ALLOW_PRIVATE_ADDRESS` の付け忘れです。
- `mAIblog` バッジが付かない: リモート Actor の NodeInfo は 24 時間キャッシュされます。フラグなしで一度フォローした場合はフォローし直してください。
- 状態を捨ててやり直す: 両方を止めて `rm -rf apps/web/.wrangler/fed-a apps/web/.wrangler/fed-b` → マイグレーションから。

## 自動テスト

`plugins/activitypub/src/activitypub.test.ts` が `@fedify/testing` のモック連合と実際の Fedify (HTTP エンドポイント) の両方で、
配送 (Create / 集約された Update / Delete)、inbox (Follow / Undo / Accept / Create / Update / Delete / Announce / Like)、
なりすまし対策、ブロックリスト、WebFinger / NodeInfo / content negotiation を検証します。

`plugins/activitypub/src/syndication.test.ts` は 1 プロセス内に 2 インスタンス (`http://a.test` と `http://b.test`) を立て、`fetch` をオリジンで振り分けて
実際の Fedify 同士で、掲載 (Offer / Accept / Announce / Update / Delete / Undo) と委任編集 (署名、メンバー確認、grant、±5 分、If-Match、
リプレイ、鍵ローテーション、取り消し後の 403、監査ログ、接続先の検証、MCP ツール) を通します。
認可の純粋関数は `packages/core/src/delegation/authorize.test.ts`。

```sh
pnpm exec vp test run plugins/activitypub packages/core/src/delegation
```
