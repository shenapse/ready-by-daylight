---
title: manifest.yaml
description: manifest.yaml のスキーマ v3 リファレンス。schema_version、slug、name、description、catalog_version、visibility の設定方法を解説します。
---

`manifest.yaml` は、すべてのルールセットのルート直下に**必須**のファイルです。ルールセットの基本情報、固定するゲームデータカタログのバージョン、および公開時のデフォルト表示ポリシーを定義します。

JSON Schema：<a href="/docs/schemas/manifest.schema.json">manifest.schema.json</a>

## 記述例

```yaml
schema_version: 3
slug: dbdl-season-12
name:
  en: "DBDLeague Season 12"
  ja: "DBDLeague シーズン12"
catalog_version: "2026.9.30"
description:
  en: "Official competitive ruleset for Season 12 Division 1."
  ja: "シーズン12 ディビジョン1 公式競技ルールセット。"

visibility:
  show_general_rules: true
  show_groups: false
  show_killer_overrides: true
  show_notes_in_crafter: true
  allow_text_export: true
  allow_data_download: false
```

## フィールド一覧

| フィールド | 型 | 必須 | 説明 |
| --- | --- | :---: | --- |
| `schema_version` | `3`（固定値） | 必須 | 必ず `3` を指定します。旧バージョンや v1/v2 キーは拒否されます。 |
| `slug` | `string` | 必須 | URL に使える小文字識別子（`^[a-z0-9]+(?:[-_][a-z0-9]+)*$`）。 |
| `name` | `LocalizedText` | 必須 | ルールセットの表示名（文字列またはロケールマップ、各言語最大 100 文字）。 |
| `catalog_version` | `string` | 必須 | このルールセットが固定するゲームカタログのバージョン（例：`"2026.9.30"`）。 |
| `description` | `LocalizedText` | 任意 | ルールセットの短い説明文（文字列またはロケールマップ、各言語最大 2,000 文字）。 |
| `visibility` | `object` | 任意 | 公開時のデフォルト表示ポリシー。各サブキーはすべて任意の真偽値です。 |

未定義のトップレベルキーがあると `schema_violation` エラーになります。

## `catalog_version`

`catalog_version` を固定しておくことで、将来のゲームアップデートやカタログ同期によって公開済みの大会ルールが勝手に変わるのを防ぎます。

- `catalog_version` より後に追加されたゲーム内要素は、コンパイラによってすべて無視されます。
- `@rbd/catalog` に存在しないバージョンを指定すると `unknown_catalog_version` エラーになります。
- より新しいカタログバージョンが利用可能な場合は、`catalog_update_available` 警告が表示されます。
- `catalog_version` を上げるときは、[`pool.yaml`](/ja/schema/pool/#カタログ更新時のワークフロー) の `selected_from_catalog` を記録・維持しておくことで、新コンテンツが勝手に解禁されず `out_of_pool` のまま保たれます。

## `visibility`

公開後のルールセットが一般ユーザーやプレイヤーにどう見えるかを制御します。ここで設定したデフォルト値は公開後の管理画面からも切り替えられます。伏せ字処理や公開出力の詳しい仕様は [公開範囲設定とプレイヤーへの表示](/ja/guides/visibility/) を参照してください。

| キー | 型 | `false` にしたときの挙動 |
| --- | --- | --- |
| `show_general_rules` | `boolean` | 独立した「共通ルール」セクションを非表示にします（キラー別の最終ルール自体は引き続き閲覧できます）。 |
| `show_groups` | `boolean` | グループ定義と所属関係を隠し、キラー別の最終ルールだけを見せます。公開される運営メモや更新履歴に含まれるグループ名・スラッグも単語単位で伏せ字になります。 |
| `show_killer_overrides` | `boolean` | キラー個別調整の内訳表示を隠します。 |
| `show_notes_in_crafter` | `boolean` | 運営メモ（`notes`）をバランス閲覧画面のみに表示し、ビルド作成画面では非表示にします。 |
| `allow_text_export` | `boolean` | 閲覧だけを許可し、表示中のルールの Markdown・テキスト出力を無効にします。デフォルトは `true` です。`allow_data_download` が `true` のときは `false` にできません。 |
| `allow_data_download` | `boolean` | 生の YAML ファイル（インライン `# コメント` を含む）およびコンパイル済みデータのダウンロードを無効にします。`false` のときは、インラインコメントの理由も公開出力から除外されます。 |

:::caution[`show_groups: false` のときの単語マッチによる伏せ字処理]
`show_groups` を `false` にすると、公開される運営メモや更新履歴の中からグループ名・スラッグが単語単位で伏せ字（`[hidden]`）に置き換わります。非公開にするグループには、運営メモで普段使いそうな一般的な単語（例：「通常」「禁止」「All」「Ban」など）を付けないようにしてください。
:::
