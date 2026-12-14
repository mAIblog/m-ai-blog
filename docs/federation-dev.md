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
   集約時間内に何度更新しても、配られるのは最後の版だけです。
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

## うまくいかないとき

- フォローが「承認待ち」のまま: 相手側のログに `POST /users/<id>/inbox 202` と `QUEUE m-ai-blog-federation` が出ているか確認します。
  出ていなければ `BETTER_AUTH_URL` とポートの不一致、または `FEDERATION_ALLOW_PRIVATE_ADDRESS` の付け忘れです。
- `mAIblog` バッジが付かない: リモート Actor の NodeInfo は 24 時間キャッシュされます。フラグなしで一度フォローした場合はフォローし直してください。
- 状態を捨ててやり直す: 両方を止めて `rm -rf apps/web/.wrangler/fed-a apps/web/.wrangler/fed-b` → マイグレーションから。

## 自動テスト

`plugins/activitypub/src/activitypub.test.ts` が `@fedify/testing` のモック連合と実際の Fedify (HTTP エンドポイント) の両方で、
配送 (Create / 集約された Update / Delete)、inbox (Follow / Undo / Accept / Create / Update / Delete / Announce / Like)、
なりすまし対策、ブロックリスト、WebFinger / NodeInfo / content negotiation を検証します。

```sh
pnpm exec vp test run plugins/activitypub
```
