---
title: ビルド監視 API と Webhook
description: 外部IDによるビルドの同期、応答の読み方、HTTPS通知の署名検証、手元のビルドをCLIで検証する方法をまとめています。
---

外部サービスのビルドをRBDに保存して再検証する場合は同期APIを使います。自分のサーバーで管理を続ける場合は、[ビルド監視](/ja/guides/build-watch/) にビルドを登録せずに「ルール更新ごと」の通知を受け取り、自分の環境で `rbd check-builds` を実行できます。

## 認証とエンドポイント

監視リストの「Sync API」に表示されるURLに、`Authorization: Bearer <token>` を付けて送信します。PUT では `Content-Type: application/json` を指定します。トークンは監視リストごとに発行され、表示は一度だけです。有効期間は最長90日で、発行者が管理権限を失うと使えなくなります。

| メソッドとパス | 権限 | 応答 |
| --- | --- | --- |
| `GET /api/watch/v1/lists/{id}` | `read` または `sync` | `watchlist`、`target`、全ビルドの `builds` |
| `PUT /api/watch/v1/lists/{id}/builds` | `sync` | GET の内容に `ok` と `changes` を追加 |
| `PUT /api/watch/v1/lists/{id}/builds/{externalId}` | `sync` | 1件の `build` と `changes.gallery`。作成時は HTTP 201、更新時は 200 |
| `DELETE /api/watch/v1/lists/{id}/builds/{externalId}` | `sync` | `ok` と掲載終了件数 `endedSheets` |

401 の場合はトークンの有無、有効期限、取り消しの有無に加え、発行者が今もリストを管理できるか確認してください。403 の場合はリストID、トークンの権限、発行者のアカウント停止や利用条件を確認してください。

## 一括同期

:::caution[mode を省略すると replace になります]
`replace` はリクエストに含まれないIDの同期済みビルドを削除します。空の配列を送ると同期済みビルドをすべて削除し、対応する[ギャラリー](/ja/guides/build-gallery/)のシートも直ちに掲載を終了します。外部IDのないビルドは残ります。部分更新には `upsert` を指定してください。
:::

ほかのビルドを残して1件を更新する、一括 PUT のリクエスト例です。

```json
{
  "mode": "upsert",
  "builds": [
    {
      "externalId": "runner-1",
      "title": "Runner",
      "build": {
        "mode": "solo_survivor",
        "survivor": {
          "perks": ["lithe", null, null, null],
          "addons": [null, null]
        }
      }
    }
  ]
}
```

- `externalId` はビルドごとに固定し、重複のない1〜128文字の印字可能文字列を使います。前後に空白は入れられません。単体 PUT の場合は配列内のオブジェクトを送り、IDは本文から除いてパスに指定します。
- `title`（0〜120文字）と `build` は必須です。タイトルのないビルドには `null` ではなく空文字列を送ります。応答とWebhookの `title` も空文字列になります。`externalUrl`（HTTPS）と `note` は省略すると既存値を保持し、`null` で消去します。
- `solo_survivor` はビルド作成で[入力人数を1人にした場合の判定](/ja/concepts/build-validation/)に対応します。`survivor_squad` の `survivors` に1人だけを渡すと、チームの必須条件をその1人で満たす必要があります。

ルール違反があっても同期は成功します。ビルドごとの `status` と `violations` を確認してください。一括同期の応答には `changes` 内に作成・更新・変更なし・削除・掲載終了の件数がそれぞれ `created`、`updated`、`unchanged`、`deleted`、`endedSheets` として入ります。同期したビルドは同期元で修正し、再送します。

### ギャラリーへの公開

管理者が[自動公開](/ja/guides/build-gallery/#自動公開)をオンにしている場合、PUT で作成したビルドと、公開中のビルドへの変更は、ギャラリーにも公開されます。公開せずに保存するには、`mode` や `builds` と並べて `"publish": false` を送ります。単体 PUT では本文に含めます。自動公開がオフなら、この項目は何にも影響しません。リクエストで変更のなかったビルドは公開されません。

結果は `changes.gallery` に入ります。

| 項目 | 意味 |
| --- | --- |
| `added` | 公開された新しいビルドの件数 |
| `updated` | 閲覧者に見える内容が変わった公開中のビルドの件数 |
| `skipped` | 公開せずに保存した、新しいビルドと公開中のビルドへの変更の件数 |
| `reason` | `skipped` があるときだけ入ります。`off`、`opted_out`、または自動公開が一時停止中の理由（`withdrawn`、`hidden`、`target_unavailable`、`representative`、`enabler_lost`） |

`skipped` はエラーではなく、ビルドは保存されています。

## 汎用 HTTPS Webhook

受信時は処理の前に `X-RBD-Signature-256` を検証します。`X-RBD-Timestamp` の値、ピリオド、受信したままの本文を順に連結し、Webhook の署名用シークレットを鍵に HMAC-SHA256 を計算します。`sha256=<16進数のダイジェスト>` とヘッダーの値を定数時間で比較してください。JSON を解析してから再変換するとバイト列が変わることがあります。時刻はヘッダーでは Unix 秒、本文の `createdAt` ではミリ秒です。

`X-RBD-Event` と `X-RBD-Delivery` は本文の `event` と `deliveryId` に対応します。共通項目として `watchlist`、`target`、`totals`、`regressions`、`resolved` も届きます。

| イベント | 確認する内容 |
| --- | --- |
| `build_regression`、`build_resolved`、`ruleset_updated` | 編集中のビルドに加え、`gallery` があればその中の `regressions` と `resolved` も確認します。公開中のコピーだけが違反になる場合があります。違反の詳細は各項目につき最大20件です。 |
| `gallery_sheets_removed` | `removedSheets` に元ビルドのIDと公開時のタイトルが入ります。掲載終了したシートに検証結果はありません。 |
| `test` | 通知先のテスト送信です。ルールの更新を意味しません。 |

チームメイトによる修正通知は Discord 専用です。送信失敗時の再送はなく、5回連続で失敗すると配信が停止します。障害から復旧したら GET で現在の状態を確認してください。

## 手元のビルドを検証する

`rbd` コマンドの入手方法は [CLI の準備](/ja/guides/workflows/#cli-の準備)を参照してください。

```sh
rbd check-builds ./builds --ruleset league/main --format json
rbd check-builds ./sheets --from-sheet
```

`league/main` は団体とルールセットのスラッグに置き換えます。版を固定する場合は `--ruleset` に `--version <tag>` を併用します。`--from-sheet` は各PNGが参照するルールの**最新版**を使います。ビルド作成で開くと記録された旧版を使うPNGでも同様です。終了コードは成功時が 0、違反ありの場合が 1（`--no-fail-on-invalid` 指定時を除く）、引数・入力・取得エラーが 2 です。

JSON の結果の `environment` には、判定に使ったソフトウェアの情報が入ります。`rbd` の `version` と `commit`、`rbd` が収録する最新のカタログ、対応するルールセット形式のバージョンです。ルールのバージョンと、ルールが固定しているカタログのバージョンは、各ビルドの `ruleset` に入ります。`npx @ready-by-daylight/cli@<バージョン>` を使い、`--version <tag>` でルールの版を固定すれば、後から同じ検証をやり直せます。`GET /api/version` は Web サイト側の同じ情報を返します。Web サイトと `rbd` のバージョンは異なる場合があります。
