---
title: pool.yaml
description: pool.yaml のスキーマ v3 リファレンス。採用コンテンツのカットオフ、除外設定、プール例外、マッププール、カタログ更新時の挙動を解説します。
---

`pool.yaml` は**任意**のファイルです。省略した場合は、固定カタログ（`manifest.yaml` の `catalog_version`）に含まれる全要素がプールに入ります。配置した場合は、大会で採用するコンテンツの範囲をここで絞り込みます。プール外になった要素は `out_of_pool` となり、`general.yaml`・グループファイル・キラー別ファイルのどの制限や例外を使っても許可することはできません。

JSON Schema：<a href="/docs/schemas/pool.schema.json">pool.schema.json</a>

## 記述例

```yaml
# このカットオフを選定した基準カタログバージョン
selected_from_catalog: "2026.9.30"

# リリース時期の上限（指定値を含む）
until_chapter: chorus_of_sin
until_date: "2026-10-01"

# チャプター単位・要素単位の除外
exclude_chapters: []
disabled_killers:
  - the_skull_merchant
disabled_perks: []
disabled_items:
  - rainbow_map                  # イベント限定アイテムのため除外
  - winter_party_starter
disabled_addons:
  - refined_serum                # イベント限定アドオン
  - broken_bulb
disabled_offerings: []
disabled_maps: []

# プール例外：カットオフや exclude_chapters にかかわらず個別に採用
include_killers: []
include_perks:
  - wicked
include_items: []
include_addons: []
include_offerings: []
include_maps: []

# disabled_maps の代替として使えるマッププール指定（whitelist か blacklist の一方のみ）
# maps:
#   whitelist:
#     - coal_tower_1
#     - dead_dawg_saloon
```

## フィールド一覧

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `selected_from_catalog` | `string` | プール選定を行った基準カタログバージョン。これより後のカタログで追加された要素は、`include_*` で個別採用するかこの値を更新するまで `out_of_pool` のまま保たれます。 |
| `until_chapter` | `string`（チャプタースラッグ） | チャプターのリリース順による上限（指定チャプターを含む）。これより後のチャプターの要素は `out_of_pool` になります。 |
| `until_date` | `string`（`YYYY-MM-DD`） | ISO-8601 形式の日付による上限（指定日を含む）。これより後にリリースされた要素は `out_of_pool` になります。 |
| `exclude_chapters` | `string[]` | プールから除外するチャプタースラッグの一覧。 |
| `disabled_killers` | `string[]` | プール外（`out_of_pool`）にするキラースラッグの一覧。 |
| `disabled_perks` | `string[]` | プール外にするパーク（スラッグまたは英語名）の一覧。 |
| `disabled_items` | `string[]` | プール外にするサバイバーアイテムスラッグの一覧。 |
| `disabled_addons` | `string[]` | プール外にするアイテムアドオン／キラーアドオンスラッグの一覧。 |
| `disabled_offerings` | `string[]` | プール外にするサバイバー／キラーオファリングスラッグの一覧。 |
| `disabled_maps` | `string[]` | プール外にするマップスラッグの一覧。空でない状態で `maps` と併用はできません。 |
| `maps` | `{ whitelist?: string[], blacklist?: string[] }` | プール全体のマップリスト（`whitelist` か `blacklist` のどちらか一方のみ）。 |
| `include_killers` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するキラー。 |
| `include_perks` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するパーク（スラッグまたは英語名）。 |
| `include_items` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するアイテム。 |
| `include_addons` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するアイテム／キラーアドオン。 |
| `include_offerings` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するオファリング。 |
| `include_maps` | `string[]` | カットオフや `exclude_chapters` にかかわらず採用するマップ。 |

未定義のトップレベルキーがあると `schema_violation` エラーになります。

## 優先順位のルール

1. **カットオフ（`selected_from_catalog`、`until_chapter`、`until_date`）と `exclude_chapters`：**
   - `until_chapter` と `until_date` の両方を指定した場合、**両方**を満たす必要があります（より早い方の区切りが効きます）。
   - カットオフを変更・解除しても、`include_*`、`disabled_*`、`exclude_chapters`、および `manifest.yaml` の `catalog_version` はそのまま維持されます。
2. **プール例外（`include_*`）：**
   - カットオフ・`selected_from_catalog`・`exclude_chapters` で除外された要素を個別にプールへ入れます。
   - `include_*` が行うのは「バランス評価の対象にすること」だけです。`general.yaml`・グループ・キラー別ファイル・ホットフィックスでの禁止を解除する効果はありません。
3. **個別除外（`disabled_*`）：**
   - `disabled_*` は `pool.yaml` 内で最優先です。同じ要素を `include_*` と `disabled_*` の両方に書くと `conflicting_rule` エラーになります。

## `maps`

`maps` には `whitelist` または `blacklist` のどちらか一方だけを指定できます。

| `maps` の指定 | 挙動 |
| --- | --- |
| `blacklist: [...]` | 列挙したマップが `out_of_pool` になります（`disabled_maps` と同じ効果）。空の `blacklist: []` は何も制限しません。 |
| `whitelist: [...]` | 列挙して**いない**すべてのマップが `out_of_pool` になります。空の `whitelist: []` はプール内のマップを 0 件にし、`empty_whitelist` 警告を出します。 |
| 省略または `{}` | カットオフ、`exclude_chapters`、`disabled_maps`、`include_maps` のみで決まります。 |

- **`maps.whitelist` はプールを絞り込むだけです。** `maps.whitelist` に書いたマップであっても、`until_chapter`・`until_date`・`selected_from_catalog`・`exclude_chapters` を通過する必要があります。カットオフで除外されている場合は `out_of_pool_reference` 警告が出るため、採用するには `include_maps` にも追加してください。
- `maps.whitelist`・`maps.blacklist` のどちらでも `except` は使えません。
- 空の `disabled_maps: []` であれば `maps` と並存しても問題ありません。

### マップ設定の競合表

| `pool.yaml` 内の組み合わせ | 診断コード |
| --- | --- |
| `maps.whitelist` と `maps.blacklist` の両方を指定 | `conflicting_rule`（エラー） |
| 空でない `disabled_maps` と `maps.blacklist` を併用 | `duplicate_definition`（エラー） |
| 空でない `disabled_maps` と `maps.whitelist` を併用 | `conflicting_rule`（エラー） |
| 同じマップを `include_maps` と `maps.blacklist` の両方に記載 | `conflicting_rule`（エラー） |
| `include_maps` にあるマップが `maps.whitelist` から漏れている | `conflicting_rule`（エラー） |
| `maps.whitelist` にあるマップがカットオフで除外されており `include_maps` にもない | `out_of_pool_reference`（警告） |

## カタログ更新時のワークフロー

Dead by Daylight に新チャプターが実装され、[`manifest.yaml`](/ja/schema/manifest/) の `catalog_version` を上げるときは次のように進めます。

1. `selected_from_catalog` が自動的に記録（または直前のバージョンに維持）されるため、新しく追加された要素は大会に勝手に混ざらず `out_of_pool` のままになります。
2. 新パーク・新キラー・新マップを個別に採用したい場合は `include_*` に追加します。新リリース全体をまとめて採用する準備ができたら、`selected_from_catalog`（必要に応じて `until_chapter` / `until_date` も）を進めます。
3. 既存要素への変更（アドオンのレアリティ変更など）によって `ban_rarities` の対象が変わる場合があるため、公開前の差分画面を必ず確認してください。
