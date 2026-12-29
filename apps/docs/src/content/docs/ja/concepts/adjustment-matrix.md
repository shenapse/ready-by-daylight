---
title: 調整項目とスコープ対応表
description: どの YAML ファイルがどのバランス設定を担当し、関連するキー同士がファイル間でどう作用するかをまとめた一覧です。
---

「このルールはどのファイルに書けばいいのか」「別のファイルの設定とぶつかったときどうなるか」を素早く確認するためのリファレンスです。

## スコープ × 調整項目マトリクス

| 調整項目 / 設定 | [`manifest.yaml`](/ja/schema/manifest/) | [`pool.yaml`](/ja/schema/pool/) | [`general.yaml`](/ja/schema/general/) | [`groups/assignment.yaml`](/ja/schema/groups/) | [`groups/<group>.yaml`](/ja/schema/groups/) | [`killers/<killer>.yaml`](/ja/schema/killers/) | ホットフィックス |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| ルールセット基本情報（`schema_version`, `slug`, `name`, `description`） | **可** | — | — | — | — | — | — |
| 固定ゲームデータ（`catalog_version`） | **可** | — | — | — | — | — | — |
| 公開範囲設定（`visibility.*`） | **可** | — | — | — | — | — | — |
| 採用カットオフ（`selected_from_catalog`, `until_chapter`, `until_date`, `exclude_chapters`） | — | **可** | — | — | — | — | — |
| プール除外（`disabled_*`）・プール例外（`include_*`） | — | **可** | — | — | — | — | — |
| グループ定義・排他セット・所属キラー | — | — | — | **可** | — | — | — |
| 運営メモ（`notes`） | — | — | **可** | — | **可** | **可** | 上書き（`globalNotesOverride`） |
| チーム制限（`max_perk_repetition`, `perk_repetition_overrides`, `item_type_caps`） | — | — | **可** | — | **可**（厳格化のみ） | **可**（厳格化のみ） | — |
| サバイバーパーク（`survivor.perks`） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedSurvivorPerks`） |
| サバイバーコンボ（`combo_perks_ban`, `team_combo_perks_ban`） | — | — | **可** | — | **可** | **可** | — |
| サバイバーアイテム（`survivor.items`） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedItems`） |
| アイテムアドオン（`survivor.item_addons`、`ban_rarities` 含む） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedAddons`） |
| サバイバーオファリング（`survivor.offerings`） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedOfferings`） |
| キラーパーク（`killer.perks` / `killer_perks`） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedKillerPerks`） |
| キラーコンボ（`killer.combo_perks_ban` / `killer_combo_perks_ban`） | — | — | **可** | — | **可** | **可** | — |
| キラーアドオン（`killer.power_addons` / `power_addons`、`ban_rarities` 含む） | — | プールのみ | **不可**（`misplaced_key`） | — | **可** | **可** | 禁止（`bannedAddons`） |
| キラーオファリング（`killer.offerings` / `killer_offerings`） | — | プールのみ | **可** | — | **可** | **可** | 禁止（`bannedOfferings`） |
| マップ（`maps`） | — | **可**（`whitelist` / `blacklist` または `disabled_maps`） | — | — | — | **可**（`whitelist` / `blacklist` / 配列） | 禁止（`bannedMaps`） |
| キラー使用不可・試合フラグ（`disabled`, `anti_facecamp_permitted`） | — | `disabled_killers` | — | — | — | **可** | `disabledKillers` |
| 制限に対する例外（`except`） | — | — | `killer` または `group` | — | `killer` または *他の* `group` | **不可** | **不可** |

### 一部のキーが特定ファイルに限定されている理由

- **`general.yaml` で `killer.power_addons` が禁止されている理由（`misplaced_key`）：** キラーアドオンは各キラー固有の装備であり、全キラー共通のプールを持たないためです。ティア単位でレアリティ制限をかけたい場合は `groups/<group>.yaml` に（例：`ban_rarities: [very_rare, ultra_rare]`）、個別キラーの調整は `killers/<killer>.yaml` に書きます。
- **`maps` が `pool.yaml` と `killers/<killer>.yaml` に限定されている理由：** `pool.yaml` で大会全体のマッププールを決め、各キラーのファイルで「そのプールの中から使えるマップ」を絞り込む設計になっているためです。
- **`disabled` と `anti_facecamp_permitted` が `killers/<killer>.yaml` にある理由：** キラー個別の試合設定だからです。なお、キラーをプールごと外して `out_of_pool` にしたい場合は `pool.yaml` の `disabled_killers`、一時的な緊急停止にはホットフィックスの `disabledKillers` を使います。
- **`killers/<killer>.yaml` で `except` が使えない理由：** すでに特定の 1 キラーだけを対象にしているため、例外を書くのではなくルール自体を直接書き換えるのが自然なためです。

## 関連するキー同士の相互作用

### 1. `catalog_version` と `pool.yaml` の採用範囲

| 設定 | 役割 | 相互作用 |
| --- | --- | --- |
| `manifest.yaml` → `catalog_version` | どのゲーム内要素が「存在するか」を固定します。 | これより新しいカタログで追加された要素は存在しない扱いとなり、参照すると `unknown_slug` エラーになります。 |
| `pool.yaml` → `selected_from_catalog` | 現在のプール選定を行った基準カタログバージョンを記録します。 | `catalog_version` を上げた際に自動で記録されます。`selected_from_catalog` より後に追加された要素は、`include_*` で個別採用するか `selected_from_catalog` を進めるまで `out_of_pool` のまま保たれます。 |
| `pool.yaml` → `until_chapter`・`until_date` | リリース時期による上限（指定値を含む）。 | 両方指定した場合、**両方**を満たす必要があります（より早い方の区切りが効きます）。 |
| `pool.yaml` → `exclude_chapters` | 指定チャプターに属する全要素を除外します。 | `include_*` で個別採用できます（ただし `disabled_*` にも入っている場合は除外が勝ちます）。 |
| `pool.yaml` → `include_*` | カットオフや `exclude_chapters` にかかわらず個別要素をプールに入れます。 | バランス評価の対象にするだけで、`disabled_*` や各ファイルの禁止ルールは上書きしません。 |
| `pool.yaml` → `disabled_*` | 指定要素をプール外（`out_of_pool`）にします。 | `pool.yaml` 内で最優先です。同じスラッグを `include_*` と `disabled_*` の両方に書くと `conflicting_rule` エラーになります。 |

### 2. `ban_rarities` と `blacklist` / `whitelist`

`item_addons` と `power_addons` のブロックでは、`ban_rarities` と `blacklist`（または `whitelist`）を同じブロック内に併用できます。

- 両方のチェックを通過する必要があります（AND 条件）。
- ウルトラレアのアドオンを `whitelist` に書いても `ban_rarities: [ultra_rare]` は解除されません。解除するには `ban_rarities` の項目側に例外を書きます（例：`{ rarity: ultra_rare, except: [{ slug: gel_dressings }] }`）。
- `{ rarity: common }` のようなホワイトリスト項目はそのレアリティのアドオンをすべて許可しますが、これも禁止は解除しません。同じブロックの `whitelist` と（例外なしの）`ban_rarities` に同じレアリティを書くと `conflicting_rule` エラーになります。
- レアリティ例外は、`slug` のみ（その禁止が効く全場面で免除）、`killer` / `group` のみ（対象に対してそのレアリティ全体を免除）、または `slug` と `killer` / `group` の組み合わせで指定できます。

### 3. `perk_repetition_overrides` と `max_perk_repetition`

- **同一スコープ内：** `perk_repetition_overrides` は、そのスコープ内でのみ該当パークの `max_perk_repetition` を置き換えます。厳しくする（`0`）ことも、緩くする（`max_perk_repetition: 1` に対して `2`）ことも可能です。
- **スコープ間：** 適用される全スコープの解決済み上限を比較し、**最も低い値**が勝ちます。グループやキラー別ファイルで `max_perk_repetition: 1` を書く際、`borrowed_time: 2` を併記しないと、そのキラー対面では `borrowed_time` も `1` に引き下げられます。
- より広いスコープ（グループから見た `general.yaml`、キラーから見た `general.yaml` および所属グループ）より緩い値を書いても効力がなく、`overruled_team_limit` 警告が出ます。

### 4. `groups/assignment.yaml` の `exclusive` とグループ例外

- `exclusive` がチェックするのは所属関係だけです。同じ排他セット内の 2 グループにキラーを入れると `exclusive_group_conflict` エラーになります。
- グループ例外（`except: [{ group: c-tier }]`）は所属に動的に連動します。キラーを `c-tier` に入れると、他の非排他グループ（例：`high-mobility`）に同時所属していても、`general.yaml` や他グループファイル内の `group: c-tier` 例外がすべて適用されます。
- グループファイル内で**別の**グループを `except` に指定すると、「両方のグループに属するキラーだけ免除する」ルールが書けます（例：`high-mobility` の禁止に `except: [{ group: c-tier }]` を付ける）。

### 5. `pool.yaml` の `maps` と `killers/<killer>.yaml` の `maps`

- `pool.yaml` の `maps`（または `disabled_maps`）が、大会のマッププール全体を決めます。`pool.yaml` の `maps.whitelist` はプールを絞り込むだけで、`until_chapter` や `until_date` で外れたマップを採用する効果はありません（採用するには `include_maps` にも追加してください）。
- `killers/<killer>.yaml` の `maps` は、そのプールをキラー向けにさらに絞り込みます。プール外のマップを参照すると `out_of_pool_reference` 警告が出て、`out_of_pool` のままになります。
- `killers/<killer>.yaml` では、空の配列 `maps: []` は「プール内の全マップを許可」を意味するのに対し、`maps: { whitelist: [] }` は「全マップを禁止」（`empty_whitelist` 警告）を意味する点に注意してください。
