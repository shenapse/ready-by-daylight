---
title: groups/assignment.yaml & groups/<group>.yaml
description: キラーグループの定義、排他セット、所属キラー、グループ別制限、およびグループ間例外のスキーマ v3 リファレンスです。
---

キラーグループを使うと、競技ティア（`tier-1`〜`tier-5`）、プレイスタイル分類（`high-mobility`）、試験用プールなど、複数のキラーで共通の制限をまとめて管理できます。`groups/` 配下のファイルはすべて**任意**です。

JSON Schema：
- <a href="/docs/schemas/group-assignment.schema.json">group-assignment.schema.json</a>（`groups/assignment.yaml`）
- <a href="/docs/schemas/group.schema.json">group.schema.json</a>（`groups/<group>.yaml`）

## `groups/assignment.yaml`

グループの基本情報、任意の排他セット、および各グループへのキラー割り当てを定義します。

```yaml
groups:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
    color: "#ef4444"
  - slug: c-tier
    name: { en: "C Tier", ja: "Cティア" }
    color: "#22c55e"
  - slug: high-mobility
    name: { en: "High Mobility", ja: "高機動" }

# 任意：1つの排他セット内で、同じキラーは最大1グループまでしか所属できません。
exclusive:
  - [s-tier, c-tier]

# グループ -> 所属キラー。1体のキラーは最大20グループまで重複所属できます。
assignments:
  s-tier:
    - the_nurse
    - the_blight
  c-tier:
    - the_wraith
  high-mobility:
    - the_nurse
    - the_wraith
```

### フィールド一覧（`groups/assignment.yaml`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `groups` | `Array<{ slug, name?, color? }>` | グループを表示順で宣言します。並び順にルール上の優先度は**ありません**。 |
| `groups[].slug` | `string` | ファイル名に使える小文字スラッグ（`^[a-z0-9]+(?:[-_][a-z0-9]+)*$`）。`"assignment"` は予約語のため使用不可。 |
| `groups[].name` | `LocalizedText` | 任意の表示名（各言語最大 100 文字）。 |
| `groups[].color` | `string` | 任意の 16 進カラーコード（`#rgb` または `#rrggbb`、大文字・小文字不問。例：`"#ef4444"`）。 |
| `exclusive` | `string[][]` | 最大 **50 セット**。各セットには宣言済みの異なるグループスラッグを **2 つ以上**含めます。同じセット内の 2 グループに同一キラーが入っていると `exclusive_group_conflict` エラーになります。 |
| `assignments` | `Record<groupSlug, killerSlug[]>` | 各グループに所属するキラーのスラッグ一覧。 |

### 所属に関する制約

- **複数グループへの重複所属：** 1 体のキラーは最大 **20 グループ**まで所属でき（21 以上は `too_many_groups` エラー）、所属する**すべて**のグループのルールを通過する必要があります。
- **重複記載の禁止：** 1 つのグループ内に同じキラーを 2 回書くと `duplicate_group_assignment` エラーになります。
- **未所属のキラー：** どのグループにも割り当てられていないキラーは、グループ段階をスキップします。
- **グループ例外との連動：** キラーをグループに追加すると、そのグループを対象とした `except: [{ group: ... }]` ルールがすべて適用されます。所属を変更したときは、新たに許可される項目が増えていないか必ず確認してください。

## `groups/<group>.yaml`

`<group>` に所属する全キラー向けの追加制限・禁止コンボ・チーム制限・運営メモを記述します。グループファイルから `general.yaml` や別グループの禁止を解除することはできません。解除したい場合は、その禁止ルール側に `except` を書いてください。

```yaml
group: s-tier
notes:
  en: "Strictest killer slowdown restrictions."
  ja: "遅延パークへの制限が最も厳しいグループです。"

team_constraints:
  item_type_caps:
    med_kit: 1

killer:
  perks:
    blacklist:
      - grim_embrace
      - slug: pop_goes_the_weasel
        except:
          - killer: the_blight       # このグループ内の1キラーだけ免除
          - group: high-mobility     # または別グループと重複するキラーを免除
  combo_perks_ban:
    - [eruption, pop_goes_the_weasel]
  power_addons:
    ban_rarities:
      - very_rare
      - ultra_rare
  offerings:
    blacklist: []

survivor:
  perks:
    blacklist:
      - saboteur
```

### フィールド一覧（`groups/<group>.yaml`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `group` | `string` | 任意のグループスラッグ明示指定。書く場合はファイル名 `<group>.yaml` と一致している必要があります。 |
| `notes` | `LocalizedText` | 任意のグループ向け運営メモ（各言語最大 10,000 文字）。 |
| `team_constraints` | `TeamConstraints` | このグループのキラーに対して `max_survivors`・`max_perks_per_survivor`・`max_total_perks`・`max_perk_repetition`・`perk_repetition_overrides`（特定キラーや重複グループ向けの `except` を含む）・`item_type_caps` を厳格化します。`general.yaml` より緩い値を書いても効力がなく、`overruled_team_limit` 警告が出ます。 |
| `survivor` | `SurvivorRules` | サバイバー側の追加制限および `require`（`perks`、`combo_perks_ban`、`team_combo_perks_ban`、`items`、`item_addons`、`offerings`）。 |
| `killer` | `KillerRules` | キラー側の追加制限、スロット上限（`max_perks`、`max_power_addons`）、および `require`（`perks`、`combo_perks_ban`、`power_addons`、`offerings`）。`general.yaml` と異なり、ここでは `killer.power_addons` を使用できます。 |

グループファイルでは `maps` は使用できません。マップは [`pool.yaml`](/ja/schema/pool/#maps) と [`killers/<killer>.yaml`](/ja/schema/killers/#maps) で設定します。

## 別グループを対象にした例外（クロスグループ例外）

`groups/<group>.yaml` の制限に付ける `except` には、次のどちらかを指定できます。

- `killer: <killer_slug>` — 指定したキラーをこのグループの制限から免除します。
- `group: <other_group_slug>` — このグループと `<other_group_slug>` の**両方**に所属するキラーを免除します。たとえば `groups/high-mobility.yaml` の禁止に `except: [{ group: c-tier }]` を付けると、高機動でありながら C ティアに属するキラーだけを免除できます。

グループ例外に対する検証チェック：
- 自分自身のグループスラッグを `except` に指定すると `invalid_exception` エラーになります。
- このグループの所属キラーに 1 体も一致しない例外は `unused_exception` 警告になります。
- 例外を書いても他スコープの禁止が残って結局使用不可のままになる場合は `ineffective_exception` 警告になります。
