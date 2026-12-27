---
title: killers/<killer>.yaml
description: killers/<killer>.yaml のスキーマ v3 リファレンス。キラー別フラグ、マップ、キラーアドオン、短縮記法、チーム制限、対面ルールを解説します。
---

`killers/<killer>.yaml` 配下の各ファイルは**任意**です。特定の 1 キラーにのみ適用される追加制限、マップ指定、キラーアドオン制限、運営メモ、試合フラグを定義します。

JSON Schema：<a href="/docs/schemas/killer.schema.json">killer.schema.json</a>

## 記述例

```yaml
killer: the_nurse
disabled: false
anti_facecamp_permitted: false

notes:
  en: "Common add-ons only."
  ja: "コモン（茶）アドオンのみ使用可能。"

maps:
  whitelist:
    - coal_tower_1
    - dead_dawg_saloon

power_addons:
  whitelist:
    - plaid_flannel
    - wooden_horse
    - white_nit_comb
    - metal_spoon

team_constraints:
  item_type_caps:
    flashlight: 1

killer_perks:
  blacklist:
    - hex_undying
    - scourge_hook_pain_resonance

killer_combo_perks_ban: []

survivor:
  perks:
    blacklist:
      - bond
  combo_perks_ban: []
```

## フィールド一覧

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `killer` | `string` または `object` | 任意。ファイル名と一致するキラースラッグ（`the_nurse`）、または `{ slug?, max_perks?, max_power_addons?, perks?, combo_perks_ban?, power_addons?, offerings? }` をまとめたオブジェクト。 |
| `disabled` | `boolean` | `true` にすると、大会でこのキラーを使用禁止にします（プールごと除外して `out_of_pool` にしたい場合は `pool.yaml` の `disabled_killers` を使います）。 |
| `anti_facecamp_permitted` | `boolean` | このキラーの試合でフェイスキャンプ対策メーターによる自力脱出を許可するかを示すフラグ。 |
| `notes` | `LocalizedText` | このキラー対面向けの運営メモ（各言語最大 10,000 文字）。 |
| `maps` | `string[]` または `{ whitelist?, blacklist? }` | このキラーで使用できるマップの制限（下の [`maps`](#maps) を参照）。 |
| `team_constraints` | `TeamConstraints` | このキラー対面での `max_survivors`・`max_perks_per_survivor`・`max_total_perks`・`max_perk_repetition`・`perk_repetition_overrides`・`item_type_caps` を厳格化します。`general.yaml` や所属グループより緩い値を書いても効力がなく、`overruled_team_limit` 警告が出ます。 |
| `killer_max_perks` | `integer`（`0`〜`4`） | `killer.max_perks` の短縮記法。このキラーが装備できる最大パーク数。 |
| `max_power_addons` | `integer`（`0`〜`2`） | `killer.max_power_addons` の短縮記法。このキラーが装備できるパワーアドオン最大数。 |
| `power_addons` | アドオン制限ブロック（`require` 対応） | `killer.power_addons` の短縮記法。`@rbd/catalog` 上でこのキラーに属するアドオンのみ指定できます。 |
| `killer_perks` | 制限ブロック（`require` 対応） | `killer.perks` の短縮記法。 |
| `killer_combo_perks_ban` | コンボ禁止リスト | `killer.combo_perks_ban` の短縮記法。 |
| `killer_offerings` | 制限ブロック（`require` 対応） | `killer.offerings` の短縮記法。 |
| `survivor` | `SurvivorRules` | このキラーに対面するサバイバー向けの追加制限および `require`（`perks`、`combo_perks_ban`、`team_combo_perks_ban`、`items`、`item_addons`、`offerings`）。 |

### 短縮記法と `killer:` オブジェクト記法

キラー側の制限は、`killer` にスラッグだけを書く（または省略する）形でトップレベルの短縮キー（`power_addons`、`killer_perks`、`killer_combo_perks_ban`、`killer_offerings`）を使うことも、次のように `killer:` オブジェクトの中にネストして書くこともできます。

```yaml
killer:
  slug: the_nurse
  perks:
    blacklist: [hex_undying]
  power_addons:
    ban_rarities: [very_rare, ultra_rare]
  offerings:
    blacklist: []
  combo_perks_ban: []
```

ただし、同じファイル内で同じカテゴリを短縮キーと `killer:` オブジェクトの両方に重複定義してはいけません（`duplicate_definition` エラー）。

## `maps`

`maps` は、[`pool.yaml`](/ja/schema/pool/#maps) で決まった大会マッププールをこのキラー向けにさらに絞り込みます。書き方は 4 通りあります。

| 書き方 | 挙動 |
| --- | --- |
| `maps: { whitelist: [...] }` | 列挙したマップのみ使用可能。**空の `whitelist: []` は全マップを禁止**し、`empty_whitelist` 警告を出します。 |
| `maps: { blacklist: [...] }` | 列挙したマップを禁止します。空の `blacklist: []` は何も制限しません。 |
| `maps: [...]` | ホワイトリストの旧短縮記法（互換維持）。**空の `maps: []` はプール内の全マップを許可**します（`maps: { whitelist: [] }` と逆なので注意してください）。 |
| 省略 | プール内の全マップが使用可能です。 |

マップに関する重要事項：
- `maps` に `whitelist` と `blacklist` の両方を書くと `conflicting_rule` エラーになります。
- **プールが最優先：** プール外のマップをここに書いても `out_of_pool` のままで、`out_of_pool_reference` 警告が出ます。
- ホットフィックスで `bannedMaps` に指定されたマップは、`pool.yaml` と `killers/<killer>.yaml` の両方より優先して禁止されます。

## このファイルで `except` が使えない理由

キラー別ファイルは最初から 1 体のキラーだけを対象にしているため、`killers/<killer>.yaml` 内の制限（`maps`、`power_addons`、`killer_perks`、`survivor.*` など）には `except` を付けられません。このファイルで禁止している項目を許可したい場合は、その記述自体を直接編集・削除してください。また、`general.yaml` や `groups/<group>.yaml` 側の禁止をこのキラーだけ外したい場合は、禁止が書かれている側のファイルに `except: [{ killer: <このキラー> }]` を追記します。
