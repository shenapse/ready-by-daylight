---
title: ファイル構成・スラッグ・共通構文
description: スキーマ v3 のディレクトリ構成、最小 2 ファイル構成、スラッグとパーク名の表記、LocalizedText の文字数制限、インラインコメント、制限ブロック構文、バンドル上限、廃止された v1/v2 キーを解説します。
---

Ready by Daylight のルールセット（スキーマバージョン 3）は、UTF-8 の YAML ファイル群と任意の Markdown 更新履歴をまとめたフォルダです。スコープごとにファイルが分かれているため、Git や Web エディタで差分を追いやすく設計されています。

## ディレクトリ構成

```text
my-balancing/
├── manifest.yaml                # 必須：基本情報、固定 catalog_version、公開範囲設定
├── pool.yaml                    # 任意：採用カットオフ、除外設定、プール例外
├── general.yaml                 # 必須：大会全体の制限とチーム制限
├── groups/
│   ├── assignment.yaml          # 任意：グループ定義、排他セット、所属キラー
│   ├── s-tier.yaml              # 任意：グループ 's-tier' 向けの追加制限
│   └── ...
├── killers/
│   ├── the_nurse.yaml           # 任意：マップ、運営メモ、キラーアドオン、対面ルール
│   └── ...
└── changelog/
    ├── v1.0.0.md                # 任意：単一言語の Markdown 更新履歴
    ├── v1.1.0.en.md             # ……または言語ごとのファイル
    └── v1.1.0.ja.md
```

### 最小 2 ファイル構成

必須ファイルは `manifest.yaml` と `general.yaml` の 2 つだけです。それ以外はすべて省略できます。

```yaml
# manifest.yaml
schema_version: 3
slug: weekend-cup
name: "Weekend Cup"
catalog_version: "2026.9.30"
```

```yaml
# general.yaml
team_constraints:
  max_perk_repetition: 1
survivor:
  perks:
    blacklist:
      - adrenaline
```

## エンティティスラッグとパーク名の書き方

すべてのゲーム内要素は数値 ID ではなく、安定した小文字のスラッグで指定します。ファイルレベルのスラッグ（`manifest.slug`、グループスラッグ、キラーファイル名）は次のパターンに一致する必要があります。

```text
^[a-z0-9]+(?:[-_][a-z0-9]+)*$
```

- **キラー・チャプター・アイテム・アドオン・オファリング・マップ**は、カタログ上の正規 `snake_case` スラッグで書きます（例：`the_nurse`、`scourge_hook_pain_resonance`、`coal_tower_1`、`gel_dressings`）。タイプミスがあると、コンパイラが近い候補を提案してくれます。
- **パーク**は、パーク名を書くすべての場所（プール、ブラックリスト、ホワイトリスト、例外、禁止コンボ、`perk_repetition_overrides`）で以下のいずれの英語表記も使えます。

| 表記形式 | `will_to_live` の記述例 |
| --- | --- |
| 正規スラッグ | `will_to_live` |
| 現在の英語名 | `Will to Live` |
| 旧英語名 | `Decisive Strike`、`decisive_strike` |
| 通称・略称 | `DS` |

大文字・小文字、スペース、記号の違いは無視されます（`better than new` も `Better-Than-New` も同じ扱い）。日本語など英語以外のパーク名は YAML 内では使えません。記述した表記は元の YAML にそのまま残りますが、コンパイル時には正規スラッグに統一されます。

:::caution[`: ` を含むパーク名のクォート]
`Hex: Ruin` のようにコロン＋スペースを含むパーク名は、配列要素（`- Hex: Ruin`）ならそのまま書けますが、`slug:` の後や `perk_repetition_overrides` のキーとして書くときは**必ずクォート**してください。

```yaml
blacklist:
  - slug: "Hex: Ruin"
    except:
      - group: c-tier
```
:::

## `LocalizedText` と文字数上限

`LocalizedText` 型を取るフィールド（`name`、`description`、`notes`、更新履歴の `title`、ホットフィックスの `globalNotesOverride`）には、次のどちらでも書けます。

- 単一の文字列：`"フェイスキャンプ禁止。"`
- ロケールコードをキーとする空でないマップ：`{ en: "No facecamping.", ja: "フェイスキャンプ禁止。" }`

ロケールマップの制約：
- 1 つの `LocalizedText` に含められるロケールは最大 **20 件**。
- 各ロケールキーは `/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/` に一致し、**35 文字以内**であること（例：`en`、`ja`、`pt-BR`、`zh-Hans`）。

| フィールド | 最大文字数 |
| --- | --- |
| `name`（ルールセット名・グループ名） | 100 |
| `changelog` の `title` | 200 |
| YAML のインラインコメント（`reason`） | 300 |
| `description`（`manifest.yaml`） | 2,000 |
| ホットフィックスの `reason` | 2,000 |
| `notes`（`general`・グループ・キラー・ホットフィックス） | 10,000 |

## インライン YAML コメントによる理由（`reason`）

制限項目・禁止コンボ・例外に付けた通常の `# YAML コメント` は、パーサーによってその項目の `reason`（最大 **300 文字**）として抽出されます。MCP 経由の編集でも CST ベースで YAML を書き換えるため、コメントは失われません。

```yaml
perks:
  blacklist:
    - adrenaline                  # 通電後の影響が大きすぎるため
    - slug: unbreakable
      except:
        - killer: the_nurse       # 序盤の這いずり放置への対抗手段として許可
```

**公開範囲の注意：** YAML のインラインコメントはデフォルトでは運営者用の非公開メモ扱いです。`manifest.yaml` で `visibility.allow_data_download: true` を設定した場合のみ公開出力に含まれます。一方、ホットフィックスの理由は常に公開されます。

## 制限ブロックの共通構文

`general.yaml`・グループファイル・キラー別ファイルでは、各装備カテゴリを**制限ブロック**で制御します。1 つのブロックに書けるリストは `blacklist` か `whitelist` のどちらか一方だけです（併用不可）。

### ブラックリスト形式

```yaml
perks:
  blacklist:
    - adrenaline
    - slug: unbreakable
      except:
        - group: s-tier
        - killer: the_spirit
```

### ホワイトリスト形式

```yaml
items:
  whitelist:
    - camping_aid_kit
    - flashlight
  except:                         # リスト外の項目を指定対象にだけ許可
    - slug: emergency_med_kit
      group: s-tier
```

### レアリティ単位のホワイトリスト（アドオンのみ）

`survivor.item_addons`、`killer.power_addons`、キラー別ファイルの `power_addons` では、ホワイトリストにスラッグと並べてレアリティを書けます。

```yaml
item_addons:
  whitelist:
    - rarity: common              # コモンのアドオンすべて
    - rarity: uncommon            # 医療キット用のアンコモンすべて
      item_type: med_kit
    - gel_dressings               # 個別指定も併用可
```

- `item_type` を付けると、そのレアリティのうち特定の種類のアイテム用（`med_kit`、`toolbox`、`flashlight`、`key`、`map`、`firecracker`）だけに絞れます。キラーのアドオンでは使えません。
- いずれかの項目に当てはまるアドオンはホワイトリストを通過します。他のファイルの禁止と `ban_rarities` は引き続き適用されます。
- レアリティは現在のゲームデータを参照します。`catalog_version` が固定するのは存在するアドオンだけで、レアリティは固定**されません**。ゲームの更新でレアリティが変わると、このリストで許可される範囲も変わります。変化は次の公開前レビューに表示され、新たに許可されるものには確認が必要です。範囲を固定したい場合はスラッグで列挙してください。

### `ban_rarities` を含むアドオンブロック

`survivor.item_addons`、`killer.power_addons`、キラー別ファイルの `power_addons` では `ban_rarities` も使えます。指定できるレアリティは `common`、`uncommon`、`rare`、`very_rare`、`ultra_rare`、`event` の 6 種類です。

```yaml
power_addons:
  ban_rarities:
    - very_rare
    - rarity: ultra_rare
      except:
        - slug: bloody_coil       # この禁止が効く全場面で免除
        - slug: iridescent_stone
          killer: the_trapper     # トラッパーのみ免除
        - group: c-tier           # C ティアはウルトラレア全体を免除
```

`ban_rarities` の例外には、`slug`・`killer`・`group` のうち少なくとも 1 つを指定します（`killer` と `group` は同時指定不可）。

### 禁止コンボ（`combo_perks_ban`、`team_combo_perks_ban`）

各項目は**2 つ以上の異なるパーク**の配列、または `perks` と任意の `except` を持つオブジェクトで記述します。

```yaml
combo_perks_ban:
  - [for_the_people, buckle_up]
  - perks: [pop_goes_the_weasel, eruption]
    except:
      - group: c-tier
```

### `item_type_caps` で使えるキー

`team_constraints.item_type_caps` に指定できるアイテム種別は `med_kit`、`toolbox`、`flashlight`、`key`、`map`、`firecracker` の 6 種類です（値は `0`〜`4` の整数。`0` でその種別全体を禁止）。

## バンドル・ファイルサイズの上限

ZIP 形式のルールセットバンドルをアップロード・展開する際は、以下の上限が適用されます。

| 制限項目 | 上限値 | エラーコード |
| --- | --- | --- |
| バンドル内の最大ファイル数 | 500 ファイル | `too_many_files` |
| 単一ファイルの最大サイズ | 512 KiB（524,288 バイト） | `file_too_large` |
| 展開後の合計最大サイズ | 8 MiB（8,388,608 バイト） | `bundle_too_large` |
| 文字エンコーディング | 有効な UTF-8 テキスト | `invalid_encoding` |
| ルート必須ファイル | `manifest.yaml`（最上位のラッパーフォルダ 1 階層は自動除去） | `missing_manifest` |

OS やアーカイバが自動生成するメタデータ（`__MACOSX/`、`.DS_Store`、`Thumbs.db`）は自動で無視されます。絶対パス、`..` による上位ディレクトリ参照、制御文字、重複パスは拒否されます（`unsafe_path`、`duplicate_path`）。

## 廃止された v1 / v2 キー

スキーマ v3 では、旧バージョンで使われていた以下のキーをエラーとして検出し、移行先を案内します。

| 旧キー | スキーマ v3 での置き換え先 |
| --- | --- |
| `tier` | `group`（`groups/<group>.yaml` 内） |
| `tiers` | `groups` と `exclusive`（`groups/assignment.yaml` 内） |
| `show_tiers`、`show_tier_assignments` | `visibility.show_groups`（`manifest.yaml` 内） |
| `mode` | `blacklist` または `whitelist` を直接記述 |
| `ban` | `blacklist` |
| `allow` | `allow` リストは廃止。禁止側に `except` を書くか、`whitelist` を使用 |
| `replace_combo_bans` | 禁止コンボは常に合算されるため、コンボ禁止側に `except` を使用 |

すべての検証エラー・警告については [エラー・警告リファレンス](/ja/reference/diagnostics/) をご覧ください。
