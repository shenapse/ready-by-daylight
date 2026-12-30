---
title: "公開範囲設定とプレイヤーへの表示"
description: "manifest.yaml の visibility フラグがバランス閲覧画面・ビルド作成画面・ダウンロードにどう影響するか、およびグループ名の伏せ字仕様を解説します。"
---

大会運営者によっては、プレイヤー向けルールは公開しつつも、内部のティア表や YAML コメントは伏せておきたい場合があります。Ready by Daylight では、一般ユーザーやプレビューリンクにデータが渡る前に、サーバー側で厳格な**公開プロジェクション（Visibility Projection：`projectPublicRuleset`）**を適用します。

デフォルト設定は `manifest.yaml` に記述します（[manifest.yaml](/ja/schema/manifest/) を参照）。

```yaml
visibility:
  show_general_rules: true
  show_groups: false
  show_killer_overrides: true
  show_notes_in_crafter: true
  allow_data_download: false
```

---

## `visibility` フラグ一覧

| フラグ | デフォルト | `true` のとき | `false` のとき |
| --- | :---: | --- | --- |
| `show_general_rules` | `true` | `general` スコープのルール、共通メモ、およびキラー未選択時の `baseline` 実効ルールを公開します。 | 公開データから `general` と `baseline` を除外し、運営者レイヤーの適用根拠（provenance）を取り除きます。 |
| `show_groups` | `true` | グループ定義（`groups`）、グループ別ルール、グループメモ、キラーの `groupSlugs`、グループ対象の例外を公開します。 | グループの痕跡を**すべて**除去します：グループ定義、所属キラー、グループ対象の例外、キラー別 `overrides`、運営者レイヤーの適用根拠、さらに運営メモや更新履歴内のグループ言及も伏せ字にします。 |
| `show_killer_overrides` | `true` | 各キラーの `overrides`（`show_groups` も `true` の場合）および記述された `mapList` 構造を公開します。 | キラー別 `overrides` と `mapList` を隠し、運営者レイヤーの適用根拠を取り除きます。プレイヤーは引き続きキラー別の最終ルールと使用可能マップを見られます。 |
| `show_notes_in_crafter` | `true` | 運営メモ（`notes`）をバランス閲覧画面だけでなくビルド作成画面にも表示します。 | 運営メモはバランス閲覧画面のみに表示し、ビルド作成画面をすっきり保ちます。 |
| `allow_data_download` | `false` | 生の YAML ファイル一式とコンパイル済み IR のダウンロードと、それをコピーして自分のプロジェクトを始めることを許可し、公開される適用根拠にインライン YAML コメント（`reason`）を含めます。 | 生 YAML / IR のダウンロードを無効にし、インライン YAML コメントの `reason` を公開データから除外します。 |

> **重要：** どのフラグを `false` にしても、プレイヤーとビルド作成画面がビルドの適法性を判定できるよう、各キラーの**最終的な実効ルール**（`allowed`、`banned`、`outOfPool`、使用可能マップ、実効コンボ禁止、実効チーム制限）自体は常に配信されます。

---

## 非公開レイヤーが推測されないためのサーバー側保護

`show_general_rules`・`show_groups`・`show_killer_overrides` の**いずれか 1 つでも** `false` にすると、サーバーは単にトップレベル項目を隠すだけでなく、間接的な推測経路も遮断します。

1. **運営者レイヤーの適用根拠を削除：** 適用根拠が部分的に欠けていると、どの非公開レイヤーが禁止したか逆算できてしまいます。そのため、いずれかのレイヤーが非公開のときは、全キラー共通で働く `pool` と `hotfix` の根拠だけを残し、`general`・`group`・`killer` 由来の根拠は公開データから除かれます。
2. **禁止コンボを正規順でソート：** 全レイヤー公開時は各コンボ禁止の出典スコープが保持されますが、いずれかのレイヤーが非公開のときはフラット化してアルファベット順に並び替え、記述順から所属グループが推測されないようにします。
3. **グループ対象の例外を除去：** `show_general_rules: true` であっても `show_groups: false` の場合は、`general` 内の `group:` を指す例外を取り除き、非公開グループのスラッグが漏れないようにします。
4. **排他セットは常に非公開：** `exclusiveGroups` は運営者専用データであり、フラグ設定にかかわらず公開データには一切含まれません。

---

## 注意すべきポイント

### 1. グループ名・スラッグの伏せ字処理（`show_groups: false`）

`show_groups: false` の場合、サーバーは**公開されるすべての運営テキスト**（共通メモ、キラー別メモ、更新履歴のタイトルと本文、ホットフィックスの理由・メモ）を走査し、非公開グループのスラッグと**全言語の表示名**を `[hidden]` に置き換えます。

- 単語境界を考慮して一致判定を行い、スペース・ハイフン・アンダースコアは同一視されます（`S Tier`、`S-Tier`、`s_tier` はすべて一致）。
- 3 文字以上のラベルは大文字・小文字を区別せず、1〜2 文字のラベルは大文字・小文字を区別します。

> **警告：** 非公開にするグループには、日常的によく使う日本語や英語の単語（例：「通常」「禁止」「Fast」「Range」「Basic」など）を付けないでください。`show_groups: false` にした際、運営メモや更新履歴に出てくるその単語が軒並み `[hidden]` に置き換わってしまいます。隠す予定のグループには `"Tier S"` や `"Group-HM"` のような固有の名前を使いましょう。

### 2. YAML インラインコメント・`notes`・ホットフィックス理由の違い

ルールセットには 3 種類のテキストがあり、公開される条件がそれぞれ異なります。

| テキストの種類 | 書く場所 | 公開される条件 |
| --- | --- | --- |
| **インライン YAML コメント（`reason`）** | ルール・例外・プール項目の横の `# コメント` | **`allow_data_download: true` のときのみ**（かつ該当レイヤーが公開されている場合）。それ以外は運営者用の非公開メモとして扱われます。 |
| **運営メモ（`notes`）** | `general.yaml`・`groups/<slug>.yaml`・`killers/<slug>.yaml` の `notes:` | そのスコープが公開されている限り**常に公開**（共通メモは `show_general_rules`、グループメモは `show_groups`、キラーメモは常に表示）。ビルド作成画面での表示可否は `show_notes_in_crafter` で制御します。 |
| **ホットフィックスの `reason`・`globalNotesOverride`** | 公開版の緊急ホットフィックス画面 | ホットフィックスが有効な間は**常に公開**（`show_groups: false` の場合はグループ伏せ字の対象になります）。 |

---

## 各プレイヤー向け画面への反映

| 画面・出力 | プレイヤーに見える内容 | 影響する `visibility` フラグ |
| --- | --- | --- |
| **バランス閲覧画面（Rules Explorer）** | キラー別最終ルール、マップ、禁止コンボ、チーム制限、更新履歴、および任意の共通ルール／グループタブ | `show_general_rules`、`show_groups`、`show_killer_overrides`、`allow_data_download`（コメント理由とダウンロードボタン） |
| **ビルド作成画面（Build Crafter）** | 選択したキラーに対するリアルタイム検証（`show_general_rules: true` ならキラー未選択時の共通検証も可）、違反内容の説明、任意の運営メモ | `show_general_rules`、`show_notes_in_crafter`、`allow_data_download`（違反詳細のコメント理由） |
| **ビルドシート PNG** | 装備構成とルールセットのバージョンタグを描画した画像カード | ビルド作成画面と同じ実効ルール・公開プロジェクションを反映 |
| **ルールブックの書き出し**（Discord 用 Markdown・テキスト。Web サイト、`rbd export`、ローカル版スタジオ、MCP） | バランス閲覧画面と同じ範囲のルール。運営者は `rbd export --author` や `audience: author` で全内容を書き出せます。運営者向けの JSON・ZIP は常に全内容を含みます | `show_general_rules`、`show_groups`、`show_killer_overrides` |
| **プレビューリンク（`/preview/<token>`）** | プロジェクト最新有効版（`good`）のプレイヤービュー | 同じ `visibility` ポリシーを適用。**ただし**生ファイルのダウンロードは常に無効 |

公開前に実際の見え方を確かめるには、プロジェクトのプレビュー画面で **参加者プレビュー** に切り替えて確認してください（[編集ワークフローと公開手順](/ja/guides/workflows/#プレビューと-7-日間プレビューリンク) を参照）。
