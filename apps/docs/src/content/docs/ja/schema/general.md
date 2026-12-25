---
title: general.yaml
description: general.yaml のスキーマ v3 リファレンス。大会全体の運営メモ、チーム制限、サバイバー・キラー共通ルール、例外の書き方を解説します。
---

`general.yaml` は、すべてのルールセットのルート直下に**必須**のファイルです。特定の制限に例外（`except`）が付いていない限り、**すべてのマッチ**に適用される共通の制限・禁止コンボ・チーム制限・運営メモを定義します。

JSON Schema：<a href="/docs/schemas/general.schema.json">general.schema.json</a>

## 記述例

```yaml
notes:
  en: "No duplicate perks across survivors unless explicitly noted."
  ja: "明記のない限り、サバイバー間でのパーク重複は禁止です。"

team_constraints:
  max_perk_repetition: 1         # サバイバー4人全体での同一パーク最大数
  perk_repetition_overrides:
    borrowed_time: 2             # 共通ルールでは「与えられた猶予」のみ最大2つまで許可
  item_type_caps:                # チーム内でのアイテム種別上限（0 = 禁止）
    med_kit: 2
    toolbox: 1
    flashlight: 1
    firecracker: 1
    key: 0
    map: 0

survivor:
  perks:
    blacklist:
      - adrenaline               # 通電後の影響が大きすぎるため
      - slug: deliverance
        except:
          - killer: the_nurse    # 序盤の連続ダウン対策としてナース対面のみ許可
  combo_perks_ban:               # 同一サバイバー内での併用禁止
    - [will_to_live, dead_hard]
  team_combo_perks_ban:          # サバイバー4人全体での併用禁止
    - [prove_thyself, hyperfocus]
  items:
    whitelist:
      - ranger_med_kit
      - commodious_toolbox
      - sport_flashlight
  item_addons:
    ban_rarities:
      - uncommon
      - rare
      - very_rare
      - rarity: ultra_rare
        except:
          - slug: gel_dressings
    blacklist:
      - rubber_gloves
  offerings:
    whitelist:
      - annotated_blueprint
      - bloodied_blueprint

killer:
  perks:
    blacklist:
      - hex_no_one_escapes_death
      - slug: corrupt_intervention
        except:
          - group: c-tier
  combo_perks_ban:
    - [scourge_hook_pain_resonance, grim_embrace]
  offerings:
    whitelist:
      - sacrificial_ward
```

## トップレベルフィールド

| フィールド | 型 | 必須 | 説明 |
| --- | --- | :---: | --- |
| `notes` | `LocalizedText` | 任意 | プレイヤーに表示する大会全体の運営メモ（各言語最大 10,000 文字）。 |
| `team_constraints` | `TeamConstraints` | 任意 | サバイバーチーム全体のパーク重複上限とアイテム種別上限。 |
| `survivor` | `SurvivorRules` | 任意 | サバイバーのパーク・コンボ・アイテム・アイテムアドオン・オファリングの制限。 |
| `killer` | `KillerRules`（`power_addons` を除く） | 任意 | キラーのパーク・コンボ・オファリングの制限。 |

空の `general.yaml`（`{}`）も有効で、大会全体の共通制限なしとして扱われます。

## `team_constraints`

| キー | 型 | 範囲 | 説明 |
| --- | --- | --- | --- |
| `max_perk_repetition` | `integer` | `1`〜`4` | サバイバー 4 人全体での同一パーク最大採用数（`4` は実質無制限）。 |
| `perk_repetition_overrides` | `Record<perk, integer>` | `0`〜`4` | パークごとのチーム内重複上限。`general.yaml` 自身の `max_perk_repetition` より緩くも厳しくも設定できます。 |
| `item_type_caps` | `Record<itemType, integer>` | `0`〜`4` | チーム内のアイテム種別上限。指定できるキーは `med_kit`、`toolbox`、`flashlight`、`key`、`map`、`firecracker` の 6 種。`0` でその種別を禁止します。 |

グループファイルやキラー別ファイルでは、`team_constraints` は**厳しくする方向**にしか効きません。詳しくは [ルール評価の仕組みと基本思想](/ja/concepts/mental-model/#チーム制限は厳しくなる方向にのみ働く) を参照してください。

## `survivor`

| キー | ブロック形式 | 説明 |
| --- | --- | --- |
| `perks` | 制限ブロック（`blacklist` または `whitelist` + `except`） | サバイバーパークの制限。スラッグまたは英語パーク名を使用できます。 |
| `combo_perks_ban` | コンボ禁止リスト | **同一サバイバー**での併用を禁止するパークの組み合わせ。 |
| `team_combo_perks_ban` | コンボ禁止リスト | **サバイバーチーム全体**での併用を禁止するパークの組み合わせ。 |
| `items` | 制限ブロック | サバイバーアイテムの制限。 |
| `item_addons` | アドオン制限ブロック（`blacklist` または `whitelist` + `except`、`ban_rarities` 対応） | サバイバーアイテムアドオンの制限。 |
| `offerings` | 制限ブロック | サバイバーオファリングの制限（サバイバー用および共通オファリングが対象）。 |

## `killer`

| キー | ブロック形式 | 説明 |
| --- | --- | --- |
| `perks` | 制限ブロック | キラーパークの制限。スラッグまたは英語パーク名を使用できます。 |
| `combo_perks_ban` | コンボ禁止リスト | キラーのビルド内での併用を禁止するパークの組み合わせ。 |
| `offerings` | 制限ブロック | キラーオファリングの制限（キラー用および共通オファリングが対象）。 |

### `general.yaml` で `killer.power_addons` がエラーになる理由

キラーアドオンは各キラー固有の装備であり、全キラー共通のプールを持ちません。そのため `general.yaml` の `killer` 配下に `power_addons` を書くと `misplaced_key` エラーになります。キラーアドオン（`ban_rarities` を含む）を制限したい場合は、[`groups/<group>.yaml`](/ja/schema/groups/) の `killer.power_addons`、または [`killers/<killer>.yaml`](/ja/schema/killers/) の `power_addons` に記述してください。

## `general.yaml` での例外（`except`）

`general.yaml` 内のすべての制限ブロック（`blacklist` の各項目、`whitelist` の `except`、`ban_rarities` の各項目、`combo_perks_ban` / `team_combo_perks_ban` の各項目）では、次のどちらかを例外対象に指定できます。

- `killer: <killer_slug>` — 指定した 1 キラーに対してこの制限を解除します。
- `group: <group_slug>` — `groups/assignment.yaml` でそのグループに割り当てられている全キラーに対してこの制限を解除します。

例外 1 件につき、`killer` または `group` の**どちらか一方だけ**を指定します（`ban_rarities` のみ、`slug` 単体、`killer`/`group` 単体、または `slug` と `killer`/`group` の組み合わせが選べます）。
