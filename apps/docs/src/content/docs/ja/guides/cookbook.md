---
title: "実践レシピ・パターン集"
description: "Dead by Daylight の大会バランス調整でよく使う YAML 記述パターンと CLI コマンドを、そのままコピーして使える形でまとめました。"
---

大会ルール作成で頻出するシナリオ別に、スキーマ v3 の完全な記述例をまとめています。すべてのレシピは [ルール評価の仕組みと基本思想](/ja/concepts/mental-model/) の原則（**適用される全スコープを通過したものだけが許可され、禁止の解除はその制限自体への `except` で行う**）に沿っています。

---

## レシピ 1：ティア制＋横断的な特性グループを組み合わせる

強さ別のティアには**排他セット（`exclusive`）**を使ってキラーが 2 つのティアに重複所属する事故を防ぎつつ、ティアを横断する**特性グループ**（`high-mobility` など）を自由に重ねる構成です。

**`groups/assignment.yaml`**
```yaml
groups:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
    color: "#ef4444"
  - slug: a-tier
    name: { en: "A Tier", ja: "Aティア" }
    color: "#f97316"
  - slug: c-tier
    name: { en: "C Tier", ja: "Cティア" }
    color: "#22c55e"
  - slug: high-mobility
    name: { en: "High Mobility", ja: "高機動" }
    color: "#38bdf8"

# 1体のキラーが属せるティアは最大1つ。2つ以上に入れるとエラーになります。
exclusive:
  - [s-tier, a-tier, c-tier]

assignments:
  s-tier:
    - the_nurse
    - the_blight
  a-tier:
    - the_spirit
  c-tier:
    - the_wraith
  # どのティアとも自由に重複可能
  high-mobility:
    - the_nurse
    - the_blight
    - the_wraith
```

**`groups/high-mobility.yaml`**
```yaml
group: high-mobility
notes:
  en: "Extra slowdown limits for killers with fast map traversal."
  ja: "機動力の高いキラー向けの追加遅延制限です。"

killer:
  perks:
    blacklist:
      - slug: pop_goes_the_weasel
        except:
          # high-mobility と c-tier の両方に属するキラー（ここでは the_wraith）のみ免除
          - group: c-tier
```

> **ヒント：** 重複し得るグループでは `blacklist` の利用をおすすめします。重複する 2 グループがどちらも `whitelist` を使うと、両方に載っている項目しか残らず、意図せず使用可能項目が 0 件になることがあります（[`category_fully_banned`](/ja/reference/diagnostics/#category_fully_banned)）。

---

## レシピ 2：全体では禁止し、特定のキラーやティアだけ許可する

グループファイルやキラー別ファイルから `general.yaml` の禁止を解除することはできません。例外は必ず禁止元である `general.yaml` 側に直接書きます。こうすることで、誰が免除されているかを 1 か所で確認できます。

**`general.yaml`**
```yaml
survivor:
  perks:
    blacklist:
      - adrenaline                      # 全キラー対面で禁止
      - slug: unbreakable               # 原則禁止、対象のみ例外許可
        except:
          - group: s-tier               # Sティアキラー対面では許可
          - killer: the_spirit          # スピリット対面でも許可

killer:
  perks:
    blacklist:
      - slug: corrupt_intervention
        except:
          - group: c-tier               # Cティアキラーのみ堕落の介入を使用可能
```

注意：`general.yaml` の例外が解除するのは `general.yaml` の禁止だけです。もし `groups/s-tier.yaml` や `killers/the_nurse.yaml` でも `unbreakable` を禁止していれば、ナース対面では引き続き禁止のままになり、[`ineffective_exception`](/ja/reference/diagnostics/#ineffective_exception) 警告が出ます。

---

## レシピ 3：新チャプターから特定のパークやマップだけ先行採用する

大会全体のプールは `chapter_34` で止めつつ、それより新しいチャプターのパークやマップだけを個別に解禁したい場合の手順です。

1. `manifest.yaml` の `catalog_version` が、その新要素を含むカタログバージョンになっていることを確認します。
2. `pool.yaml` の `until_chapter`（または `until_date`）は維持したまま、採用したい要素だけを `include_*` に追加します。

**`manifest.yaml`**
```yaml
schema_version: 3
slug: autumn-cup
name: "Autumn Cup"
catalog_version: "2026.9.30"
```

**`pool.yaml`**
```yaml
until_chapter: chapter_34
selected_from_catalog: "2026.9.30"

# chapter_34 カットオフの例外として個別に採用
include_perks:
  - wicked
include_maps:
  - greenville_square

# maps.whitelist を併用している場合、include_maps のマップもホワイトリストに必ず含めます
maps:
  whitelist:
    - coal_tower_1
    - wrecker_s_yard
    - greenville_square
```

- `include_*` はプールに入れるだけの設定です。`general.yaml` やグループ・キラー別ファイルで禁止されていれば、そちらが効きます。
- `pool.yaml` で `maps.whitelist` を使っているのに `include_maps` のマップをホワイトリストに入れ忘れると [`conflicting_rule`](/ja/reference/diagnostics/#conflicting_rule) エラーになります。

---

## レシピ 4：高レアリティアドオンを一括禁止し、一部だけ例外許可する

`ban_rarities` を使うと、サバイバーのアイテムアドオン（`general.yaml`・グループ・キラー別ファイルで使用可）やキラーアドオン（グループ・キラー別ファイルのみ、`general.yaml` は不可）をレアリティ単位で一括禁止できます。特定のアドオンだけ許可したい場合は `except` を付けます。

**`general.yaml`（サバイバーのアイテムアドオン）**
```yaml
survivor:
  item_addons:
    ban_rarities:
      - ultra_rare
      - rarity: very_rare
        except:
          - slug: gel_dressings
            group: s-tier               # Sティアキラー対面のみ例外許可
```

**`groups/s-tier.yaml`（キラーアドオン）**
```yaml
group: s-tier

killer:
  power_addons:
    ban_rarities:
      - very_rare
      - rarity: ultra_rare
        except:
          - slug: bloody_coil           # このグループ内で所有する全キラーで免除
          - slug: iridescent_stone
            killer: the_trapper         # トラッパーのみ免除
```

指定できるレアリティは `common`、`uncommon`、`rare`、`very_rare`、`ultra_rare`、`event` の 6 種です。

---

逆に特定のレアリティだけを許可したい場合は、ホワイトリストにレアリティを書きます。アドオンを 1 つずつ列挙する必要はありません。

```yaml
survivor:
  item_addons:
    whitelist:
      - rarity: common
      - rarity: uncommon
        item_type: med_kit
```

ゲームの更新でレアリティが変わったときの扱いは、[スキーマ](/ja/schema/overview/)の「レアリティ単位のホワイトリスト」を参照してください。

## レシピ 5：大会全体のマッププールを決め、キラー別に絞り込む

マップを設定できるのは **`pool.yaml`**（大会で採用するマップ全体）と **`killers/<slug>.yaml`**（その中から各キラーで使うマップ）の 2 か所だけです。共通ルールやグループファイルでは設定できません。

**`pool.yaml`** — 大会のマッププール：
```yaml
maps:
  whitelist:
    - coal_tower_1
    - wrecker_s_yard
    - dead_dawg_saloon
    - family_residence
```

**`killers/the_nurse.yaml`** — プールから 1 マップだけ除外する例：
```yaml
killer: the_nurse
maps:
  blacklist:
    - family_residence                  # 炭鉱・レッカーズ・死んだ犬の酒場の3マップを使用
```

**`killers/the_trapper.yaml`** — プールの一部だけを指定する例：
```yaml
killer: the_trapper
maps:
  whitelist:
    - coal_tower_1
    - dead_dawg_saloon                  # この2マップのみ使用
```

- `pool.yaml` に含まれないマップをキラー側の `maps.whitelist` に書いても `out_of_pool` のままで、[`out_of_pool_reference`](/ja/reference/diagnostics/#out_of_pool_reference) 警告が出ます。
- キラーで全マップを禁止したい場合は `maps: { whitelist: [] }` と書きます（[`empty_whitelist`](/ja/reference/diagnostics/#empty_whitelist) 警告）。旧配列形式の `maps: []` は「プール内の全マップ許可」になるため使い分けに注意してください。

---

## レシピ 6：パーク重複上限とアイテム種別上限の調整

大会全体のチーム制限を `general.yaml` に書き、特定のグループやキラー対面だけさらに厳しくするパターンです。

**`general.yaml`**
```yaml
team_constraints:
  max_perk_repetition: 1                # サバイバー4人全体で同一パークは最大1つ
  perk_repetition_overrides:
    borrowed_time: 2                    # 「与えられた猶予」のみ最大2人まで許可
  item_type_caps:
    med_kit: 2
    toolbox: 1
    flashlight: 1
    key: 0                              # 0 でそのアイテム種別を全面禁止
```

**`groups/s-tier.yaml`**
```yaml
group: s-tier

team_constraints:
  item_type_caps:
    med_kit: 1                          # Sティア対面では医療キットを 2 -> 1 に厳格化
```

**落とし穴に注意：** チーム制限はスコープをまたぐと**厳しくなる方向にしか働きません**。
- `general.yaml` の**中だけ**であれば、`max_perk_repetition: 1` に対して `borrowed_time: 2` と緩めることができます。
- しかし、`groups/s-tier.yaml` にも `max_perk_repetition: 1` と書いて `borrowed_time: 2` を併記しなかった場合、グループ側では `borrowed_time` が `1` と解釈されるため、S ティア対面の上限も `1` に引き下げられます。
- 共通ルールより緩い上限をグループやキラー別に書いても効力がなく（例：共通で `med_kit: 2` なのにグループで `med_kit: 3`）、[`overruled_team_limit`](/ja/reference/diagnostics/#overruled_team_limit) 警告が出ます。

---

## レシピ 7：旧 *Balanced by Daylight* の JSON プリセットから移行する

*Balanced by Daylight* から書き出した JSON プリセットがある場合は、`rbd` CLI（[CLI の準備](/ja/guides/workflows/#cli-の準備)を参照）でスキーマ v3 の複数 YAML 構成へ一括変換できます。

```bash
rbd import-bbd ./legacy-preset.json --out ./my-ruleset
```

変換後、編集やアップロードの前に検証とレビューを行います。

```bash
rbd validate ./my-ruleset
rbd review ./my-ruleset
```

`rbd validate` でエラーが 0 件になったら、次のいずれかの方法で運用を始められます。
- `rbd export ./my-ruleset --format zip` で ZIP 化し、<a href="/workspace">プロジェクト</a> にアップロードする
- <a href="/editor">Web エディタ</a> でブラウザ上から確認・編集する
- GitHub リポジトリにコミットし、[GitHub App 連携](/ja/guides/workflows/#3-github-app-連携) を設定する
