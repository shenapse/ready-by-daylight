---
title: "エラー・警告リファレンス"
description: "Ready by Daylight のコンパイラ・バリデータが返す全診断コード（エラー・警告）の原因と対処法をまとめたリファレンスです。"
---

Ready by Daylight のコンパイラはワークスペース内のすべてのファイルを検証し、`code`、`severity`、`file`、`line`、`column`、さらに該当する場合は修正候補（`suggestions`）や影響を受けるキラー・項目（`affected`）を含む診断情報を出力します。

- **エラー（Error）：** コンパイルと公開をブロックします。プロジェクトに下書きとして保存すること自体は可能ですが（プレビューは直前の有効な版を表示し続けます）、すべてのエラーを解消するまで公開はできません。
- **警告（Warning）：** コンパイルを止めず、**何かを許可する効力もありません**。効いていないルールや別スコープとの衝突など、公開前に確認しておきたい点を知らせます。
- **情報（Information、`severity: info`）：** 狭いスコープのファイルがホワイトリストを絞り込んでいるなど、正常な状態についての補足です。修正は不要です。プロジェクト画面では「お知らせ」として表示されます。

状況によって重要度が変わるコードが 2 つあります。[`unknown_file`](#unknown_file) はエラーか警告、[`diagnostics_truncated`](#diagnostics_truncated) は省略された診断と同じ重要度になります。

## クイックリファレンス

### エラー

| コード | 対象スコープ | 概要 |
| --- | --- | --- |
| [`invalid_path`](#invalid_path) | ワークスペース | 安全でない、または不正な相対ファイルパス |
| [`missing_file`](#missing_file) | ワークスペース | 必須ファイル（`manifest.yaml` または `general.yaml`）がない |
| [`yaml_syntax_error`](#yaml_syntax_error) | 全 YAML | YAML 構文エラー、または安全でないエイリアス展開 |
| [`schema_violation`](#schema_violation) | 全 YAML | 必須フィールド欠落、型違い、不正な値やフォーマット |
| [`unknown_key`](#unknown_key) | 全 YAML | スキーマ v3 に存在しないキー（廃止された v1/v2 キーを含む） |
| [`misplaced_key`](#misplaced_key) | `general.yaml` | グループやキラー別ではなく `general.yaml` に `power_addons` が書かれている |
| [`duplicate_definition`](#duplicate_definition) | Pool / Killer / Changelog | 同じルールや更新履歴が重複・競合する形で定義されている |
| [`file_name_mismatch`](#file_name_mismatch) | Manifest / Group / Killer | 宣言されたスラッグがファイル名またはプロジェクトのルールセットスラッグと一致しない |
| [`unknown_catalog_version`](#unknown_catalog_version) | `manifest.yaml` / `pool.yaml` | 未知のカタログバージョン、または `selected_from_catalog` が `catalog_version` より新しい |
| [`unknown_slug`](#unknown_slug) | ルール / Pool / 所属 | 固定カタログに存在しないエンティティまたはチャプターのスラッグ |
| [`unknown_item_type`](#unknown_item_type) | `team_constraints` | `item_type_caps` に無効なアイテム種別キーがある |
| [`wrong_role`](#wrong_role) | 全ルール | 逆陣営の要素が指定されている（例：`survivor` 配下にキラーパーク） |
| [`wrong_killer_addon`](#wrong_killer_addon) | `killers/<slug>.yaml` | 別キラーに属するキラーアドオンが指定されている |
| [`conflicting_rule`](#conflicting_rule) | Pool / ルールブロック / Maps | 同一ファイルまたは同一ブロック内で矛盾する指定がある |
| [`invalid_exception`](#invalid_exception) | ルールブロック / コンボ | `except` を書けない場所に例外が置かれている |
| [`duplicate_group`](#duplicate_group) | `groups/assignment.yaml` | 同じグループスラッグが重複宣言されている |
| [`duplicate_group_assignment`](#duplicate_group_assignment) | `groups/assignment.yaml` | 1 つのグループ内に同じキラーが 2 回書かれている |
| [`undeclared_group`](#undeclared_group) | Groups / 例外 | `groups/assignment.yaml` で未宣言のグループが参照されている |
| [`exclusive_group_conflict`](#exclusive_group_conflict) | `groups/assignment.yaml` | 同じ `exclusive` セット内の 2 グループに同一キラーが入っている |
| [`too_many_groups`](#too_many_groups) | `groups/assignment.yaml` | 1 体のキラーが 21 以上のグループに所属している |
| [`unknown_file`](#unknown_file) *（エラー／警告）* | ワークスペース | 旧形式の `tiers/*.yaml`（エラー）または未認識の YAML ファイル（警告） |
| [`diagnostics_truncated`](#diagnostics_truncated) *（全重要度）* | ファイル / ワークスペース | 診断件数の上限に達し、残りのチェックやメッセージが省略された |

### 警告

| コード | 対象スコープ | 概要 |
| --- | --- | --- |
| [`catalog_update_available`](#catalog_update_available) | `manifest.yaml` | より新しいゲームカタログバージョンが利用可能 |
| [`out_of_pool_reference`](#out_of_pool_reference) | Pool / 全ルール | プール外の要素を参照しており `out_of_pool` のまま |
| [`empty_whitelist`](#empty_whitelist) | Pool / ルールブロック / Maps | 空の `whitelist: []` によりカテゴリ全体が禁止されている |
| [`whitelist_entry_banned`](#whitelist_entry_banned) | Group / Killer / General | ホワイトリストに載せた項目が、リストの対象となる全キラーで他のルールにより禁止されている |
| [`duplicate_entry`](#duplicate_entry) | Pool / 全リスト | 同じ項目が 2 回書かれている |
| [`ineffective_exception`](#ineffective_exception) | General / Group | 1 つの禁止は解除したが、別の制限が残っており使用不可のまま |
| [`unused_exception`](#unused_exception) | General / Group | どの対象にも一致しない、または何も解除していない例外 |
| [`category_fully_banned`](#category_fully_banned) | スコープ横断 | 複数スコープの組み合わせによりカテゴリ内で許可される項目が 0 件 |
| [`overruled_team_limit`](#overruled_team_limit) | Group / Killer | より広いスコープの上限より緩いチーム制限で効力がない |

### 情報

| コード | スコープ | 概要 |
| --- | --- | --- |
| [`whitelist_narrowed`](#whitelist_narrowed) | Group / Killer / General | ホワイトリストの一部の項目が、一部のキラーで他のルールにより禁止されている |
| [`addon_item_banned`](#addon_item_banned) | Group / Killer / General | 使えるアイテムが 1 つもない種別のアドオンを許可している |
| [`redundant_ban`](#redundant_ban) | Group / Killer | より広いスコープのファイルですでに禁止されている |
| [`former_name`](#former_name) | 全パークリスト | パークが旧名で書かれている |

---

## エラー詳細

### `invalid_path`

- **重要度：** エラー
- **発生条件：** ワークスペース内のファイルパスを安全な相対 POSIX パスに正規化できない（`..`、先頭の `/`、バックスラッシュ、不正なパス要素を含むなど）。
- **原因：** ディレクトリトラバーサルや特殊なパスを含む `.zip` をアップロードした。
- **対処法：** ルールセットのルートからのきれいな相対パス（`manifest.yaml`、`groups/s-tier.yaml`、`killers/the_nurse.yaml` など）にしてください。

### `missing_file`

- **重要度：** エラー
- **発生条件：** 必須ファイルである `manifest.yaml` または `general.yaml` のどちらかが存在しない。
- **原因：** 必須ファイルを作らずに検証した、または ZIP 作成時に余計なフォルダ階層が挟まりルートに `manifest.yaml` が見つからない。
- **対処法：** ワークスペースのルートに `manifest.yaml` と `general.yaml` を配置してください（[ファイル構成・スラッグ・共通構文](/ja/schema/overview/) を参照）。

### `yaml_syntax_error`

- **重要度：** エラー
- **発生条件：** インデント不正、クォート閉じ忘れ、不正なコロン、マッピング内のキー重複、過度な YAML エイリアス展開などにより YAML をパースできない。
- **原因の例：**
  ```yaml
  # NG：マッピングキー内のコロンがクォートされていない
  perk_repetition_overrides:
    Hex: Ruin: 1
  ```
- **対処法：** 報告された行・列の YAML 構文を修正してください。`: ` を含むパーク名をマッピングキーや `slug:` の値に使うときは、`"Hex: Ruin": 1` や `slug: "Hex: Ruin"` のようにクォートします。

### `schema_violation`

- **重要度：** エラー
- **発生条件：** YAML 構文は正しいが、スキーマ v3 の仕様に合わない（必須フィールド欠落、型違い、数値の範囲外、文字数超過、`YYYY-MM-DD` でない日付、`#rgb` / `#rrggbb` でないカラーコード、不正なレアリティ名など）。
- **原因の例：** `schema_version: 2`、`color: "red"`、`max_perk_repetition: 5`。
- **対処法：** 報告されたパスとメッセージを、各ファイルのスキーマリファレンス（[manifest.yaml](/ja/schema/manifest/)、[pool.yaml](/ja/schema/pool/)、[general.yaml](/ja/schema/general/)、[groups](/ja/schema/groups/)、[killers](/ja/schema/killers/)、[changelog](/ja/schema/changelog/)）や `<a href="/docs/schemas/manifest.schema.json">/docs/schemas/</a>` の JSON Schema と照らし合わせて修正してください。

### `unknown_key`

- **重要度：** エラー
- **発生条件：** YAML マッピングにスキーマ v3 に存在しないキーが含まれている。
- **原因：** キー名のタイプミス、または旧スキーマ v1 / v2 のキー（`tiers`、`tier`、`show_tiers`、`show_tier_assignments`、`mode`、`ban`、`allow`、`replace_combo_bans`）が残っている。旧キーの場合は診断メッセージに移行先が表示されます。
- **対処法：** スキーマ v3 の正しいキー名に変更するか、不要なキーを削除してください。

### `misplaced_key`

- **重要度：** エラー
- **発生条件：** `general.yaml`（トップレベルまたは `killer:` 配下）に `power_addons` が書かれている。
- **原因：** キラーアドオンは各キラー固有の装備であり、`general.yaml` では指定できない。
- **対処法：** `power_addons` ブロックをグループファイル（`groups/<group>.yaml`、ティア単位のレアリティ禁止など）またはキラー別ファイル（`killers/<killer>.yaml`）に移動してください。

### `duplicate_definition`

- **重要度：** エラー
- **発生条件：** 同じルールやエントリが重複・競合する形で 2 か所に書かれている。
  - `pool.yaml` で空でない `disabled_maps` と `maps.blacklist` の両方がある。
  - `killers/<slug>.yaml` で短縮キー（`killer_perks` など）とネスト形式（`killer.perks`）の両方がある。
  - `team_constraints.perk_repetition_overrides` に同一パークの別表記が重複している（例：`will_to_live` と `DS`）。
  - `changelog/` に同じバージョンかつ同じ言語のファイルが 2 つある（例：暗黙的に `en` となる `v1.2.0.md` と `v1.2.0.en.md`）。
- **対処法：** どちらか一方に統一し、重複を削除してください。

### `file_name_mismatch`

- **重要度：** エラー
- **発生条件：**
  - `groups/<slug>.yaml` の `group:` 値が `<slug>` と一致しない。
  - `killers/<slug>.yaml` の `killer:`（または `killer.slug:`）値が `<slug>` と一致しない。
  - 団体プロジェクトのコンパイル時に、`manifest.yaml` の `slug` がプロジェクトのルールセットスラッグと一致しない。
- **対処法：** ファイル名と内部のスラッグ（またはプロジェクトのスラッグ）を一致させてください。

### `unknown_catalog_version`

- **重要度：** エラー
- **発生条件：**
  - `manifest.yaml` の `catalog_version` に、この環境に存在しないバージョンが指定されている。
  - `pool.yaml` の `selected_from_catalog` に、未知のバージョンまたは `manifest.yaml` の `catalog_version` より**新しい**バージョンが指定されている。
- **対処法：** エラーメッセージに表示される利用可能なカタログバージョンを指定し、`selected_from_catalog` を使う場合は `catalog_version` 以下にしてください。

### `unknown_slug`

- **重要度：** エラー
- **発生条件：** 参照したキラー・パーク・アイテム・アドオン・オファリング・マップ・チャプターが、固定している `catalog_version` に存在しない。
- **原因：** スラッグのタイプミス、日本語など非英語のパーク名を使った（YAML では正規スラッグと英語パーク名／略称のみ対応）、または固定している `catalog_version` より後のパッチで追加された要素を参照している。
- **対処法：** `suggestions` に表示される候補を使うか、Web エディタまたは MCP の `catalog_search` で正確なスラッグを確認してください。新パッチの要素を使いたい場合は `manifest.yaml` の `catalog_version` を上げます。

### `unknown_item_type`

- **重要度：** エラー
- **発生条件：** `team_constraints.item_type_caps` に有効でないアイテム種別キーが書かれている。
- **原因：** 個別のアイテムスラッグ（`camping_aid_kit` など）を書いてしまった、または種別名のタイプミス。
- **対処法：** `med_kit`、`toolbox`、`flashlight`、`key`、`map`、`firecracker` のいずれかを使用してください。

### `wrong_role`

- **重要度：** エラー
- **発生条件：** 逆陣営の要素が指定されている（例：`survivor.perks` にキラーパーク、`killer.combo_perks_ban` にサバイバーパーク、`killer.offerings` にサバイバー専用オファリング）。
- **対処法：** 正しい陣営（`survivor` または `killer`）のセクションへ移動してください。

### `wrong_killer_addon`

- **重要度：** エラー
- **発生条件：** `killers/<killer>.yaml` に書かれたキラーアドオンが、別のキラーの固有アドオンである。
- **対処法：** そのキラーのファイルから削除するか、所有しているキラーのファイルへ移動してください。

### `conflicting_rule`

- **重要度：** エラー
- **発生条件：** 1 つのファイルまたはブロック内に矛盾する指定がある。
  - 制限ブロックに `blacklist` と `whitelist` の両方が書かれている。
  - 制限ブロックの `require`（装備必須）に、同じブロックで禁止されている項目（`blacklist` に記載、`whitelist` から除外、または免除なしの `ban_rarities` に該当）が含まれている。
  - アドオンのブロックで、同じレアリティが `whitelist` と（例外なしの）`ban_rarities` の両方にある。
  - `maps` ブロック（`pool.yaml` または `killers/<slug>.yaml`）に `blacklist` と `whitelist` の両方がある。
  - `pool.yaml` で同じスラッグが `include_*` と `disabled_*` の両方にある。
  - `pool.yaml` で空でない `disabled_maps` と `maps.whitelist` を併用している。
  - `pool.yaml` で同じマップが `include_maps` と `maps.blacklist` の両方にある。
  - `pool.yaml` で `include_maps` に書いたマップが `maps.whitelist` から抜けている。
- **対処法：** 1 ブロックにつきリストは 1 つ（`blacklist` か `whitelist`）にし、`require` の対象が同一ブロック内で許可されていることを確認し、`pool.yaml` の矛盾を解消してください（`maps.whitelist` を使う場合は、`include_maps` に書いたマップも必ずホワイトリストに並記します）。

### `invalid_exception`

- **重要度：** エラー
- **発生条件：** ルール上 `except` を置けない場所に例外が書かれている。
  - `whitelist` がない制限ブロック直下に `except:` を書いた（ブラックリストの例外は各項目に `{ slug: ..., except: [...] }` として付けます）。
  - キラー別ファイル（`killers/<killer>.yaml`）にキラーやグループを対象とする `except` を書いた。
  - グループファイル（`groups/<group>.yaml`）で自分自身のグループ（`group: <group>`）を `except` に指定した。
- **対処法：**
  - ブラックリストの例外はブロック全体ではなく該当項目に付けてください。
  - キラー別ファイルでは例外ではなくルール自体を直接書き換えてください。
  - グループファイルではルール自体を削除するか、特定の `killer` または別の重複 `group` に絞ってください。

### `duplicate_group`

- **重要度：** エラー
- **発生条件：** `groups/assignment.yaml` の `groups:` 内で同じグループ `slug` が複数回宣言されている。
- **対処法：** 重複しているグループ宣言を統合・削除して、各スラッグが 1 回だけ現れるようにしてください。

### `duplicate_group_assignment`

- **重要度：** エラー
- **発生条件：** `groups/assignment.yaml` の `assignments` 内で、同じグループに同じキラーが 2 回以上書かれている。
- **対処法：** 重複しているキラーの行を削除してください。

### `undeclared_group`

- **重要度：** エラー
- **発生条件：** `groups/<group>.yaml`、`groups/assignment.yaml`（`exclusive` や `assignments`）、または例外（`group: <slug>`）で参照したグループスラッグが、`groups/assignment.yaml` の `groups:` で宣言されていない。
- **対処法：** `groups/assignment.yaml` の `groups:` にグループを追加するか、参照側のタイプミスを修正してください。

### `exclusive_group_conflict`

- **重要度：** エラー
- **発生条件：** `groups/assignment.yaml` の同じ `exclusive` セットに含まれる 2 つのグループ（例：`s-tier` と `a-tier`）に、同じキラーが割り当てられている。
- **原因：** キラーのティアを移動した際、元のティアから消し忘れた場合によく起きます。
- **対処法：** `groups/assignment.yaml` で片方のグループからキラーを外してください（Web エディタや MCP の `mutate_killer_groups` を使うと、排他セット内の旧グループからは自動で外れます）。

### `too_many_groups`

- **重要度：** エラー
- **発生条件：** `groups/assignment.yaml` で 1 体のキラーが 21 以上のグループに所属している。
- **対処法：** 重複するグループを整理し、すべてのキラーの所属数を 20 以下にしてください。

---

## エラーまたは警告

### `unknown_file`

- **重要度：** `tiers/*.yaml` / `tiers/*.yml` は**エラー**、それ以外の未認識 `.yaml` / `.yml` ファイルは**警告**。
- **発生条件：**
  - **エラー：** スキーマ v2 の `tiers/` フォルダにファイルがある（無視するとティア制限がサイレントに消えてしまうためエラーになります）。
  - **警告：** スキーマ v3 の構成に含まれない隠しファイル以外の `.yaml` / `.yml` ファイルがある（例：`general.yaml` ではなく `general.yml` にしてしまった、ファイル名のスペルミスなど）。そのファイルは無視されます。
- **対処法：** `tiers/*.yaml` は `groups/*.yaml` へ移行し、キーをスキーマ v3 形式に更新してください。その他のファイルは正しいパスにリネームするか削除してください。

### `diagnostics_truncated`

- **重要度：** 省略された診断と同じ（**エラー**・**警告**・**情報**）。上限は重要度ごとに別なので、情報が多くても警告は隠れません。
- **発生条件：** 単一ファイルまたはワークスペース全体の診断件数がコンパイラの上限を超え、残りの診断が省略された（未検証のファイルが残る場合もあります）。
- **対処法：** まず表示されているエラー・警告を修正してから再検証し、残りの診断を確認してください。

---

## 警告詳細

警告によって何かが許可されたり禁止が外れたりすることはありませんが、公開前に必ず内容を確認してください。

### `catalog_update_available`

- **重要度：** 警告
- **発生条件：** `manifest.yaml` の `catalog_version` が、この環境で利用可能な最新カタログバージョンより古い。
- **対処法：** 大会を意図的に旧パッチ環境へ固定している場合はそのままで問題ありません。新しいゲームデータを取り込みたいときは、`manifest.yaml` の `catalog_version` を上げます（Web エディタ、`mutate_catalog_version`、または YAML 直接編集）。`selected_from_catalog` により既存のプール選定は維持されるため、追加・変更された項目を確認してから `pool.yaml` で採用してください。

### `out_of_pool_reference`

- **重要度：** 警告
- **発生条件：**
  - `general.yaml`・`groups/<group>.yaml`・`killers/<killer>.yaml` でプール外の要素を参照している。
  - `pool.yaml` の `maps.whitelist` に載せたマップが、チャプター／日付カットオフまたは `exclude_chapters` によってプール外になっている。
- **影響：** その要素は `out_of_pool` のままです。ホワイトリストやバランスルールでプール外の要素を解禁することはできません。
- **対処法：** 不要な参照をルールファイルから削除するか、`pool.yaml` でその要素を採用してください（`disabled_*` から外す、または `include_*` に追加する。`maps.whitelist` 上のマップなら `include_maps` にも追加します）。

### `empty_whitelist`

- **重要度：** 警告
- **発生条件：** 制限ブロックに `whitelist: []` が書かれている、または `pool.yaml` / `killers/<slug>.yaml` に `maps: { whitelist: [] }` が書かれている。
- **影響：** そのカテゴリの全項目（または全マップ）が使用禁止になります。
- **対処法：** 全面禁止が意図通りか確認してください。**制限なし**にしたい場合は `whitelist` キー（または `maps` キー）自体を削除します。なお `killers/<slug>.yaml` では旧短縮記法の `maps: []` は「全マップ許可」、`maps: { whitelist: [] }` は「全マップ禁止」という違いがあります。

### `whitelist_entry_banned`

- **重要度：** 警告
- **発生条件：** `whitelist` に明示的に書いた項目が、他の制限（`general.yaml` のブラックリストや、より狭いグループのホワイトリストなど）によって、リストの対象となる**すべての**キラーで禁止されている。使用不可・プール外のキラーと、ホットフィックスによる禁止は数えません。1 体でも許可されるキラーがいれば、代わりにリストごとに 1 件の [`whitelist_narrowed`](#whitelist_narrowed) になります。ホワイトリストに書いたレアリティは、他で禁止されているかプールに存在しないために、対象のどのキラーでも**1 つも**許可されない場合だけ報告します。
- **影響：** **禁止**のままです（ホワイトリストに書いても他スコープの禁止は外れません）。
- **対処法：** その対面で本当に許可したい場合は、禁止している側の制限に `except:` を追加してください。禁止のままでよければ、誤解を避けるためホワイトリストから外しておくと分かりやすくなります。

### `duplicate_entry`

- **重要度：** 警告
- **発生条件：** 1 つのリストに同じ項目が 2 回書かれている。パークでは、旧名 `Deadlock` と現在の名前 `No Holds Barred` のような表記違いも同じ項目として扱い、メッセージに両方の表記を示します。レアリティは、前の項目が同じアドオンをすでに含む場合に重複とみなします。レアリティと、それに含まれるアドオン名の併記は報告しません。
- **影響：** ありません（1 回分として扱われます）。ただしブラックリストの `except:` は書かれたエントリだけに効くため、片方に例外を付けても、もう片方の禁止は外れません。
- **対処法：** どちらか一方を削除してください。別のパークのつもりだった場合は名前を修正してください。

### `ineffective_exception`

- **重要度：** 警告
- **発生条件：** `except` で 1 つの制限を解除したものの、別の有効な制限（別スコープのルールやレアリティ禁止）が残っており、対象キラーの一部または全部で依然として禁止されたままになっている。
- **影響：** 該当する対面では**禁止**のままです。
- **対処法：** `affected.blockedBy`（または `explain_killer_rules` / `rbd explain`）で残っている禁止元を確認してください。許可したい場合は残りの制限にも例外を付け、禁止のままでよければ不要な例外を削除します。

### `unused_exception`

- **重要度：** 警告
- **発生条件：** `except` がどの制限も実質的に解除していない。よくある原因：
  - グループファイルで指定した `killer` がそのグループに所属していない。
  - グループファイルで指定した別 `group` と共通のキラーが 1 体もいない。
  - ホワイトリストの例外に書いた `slug` が、すでに `whitelist` 本体に載っている。
  - ブラックリストやレアリティ禁止の例外に書いた要素がプール外、別レアリティ、またはそのルールの対象外。
- **対処法：** 対象のキラー・グループ・スラッグを修正するか、不要な例外を削除してください。

### `category_fully_banned`

- **重要度：** 警告
- **発生条件：** 単独のファイルでは全禁止にしていないのに、複数スコープの制限が合わさった結果、あるキラーでカテゴリ内の許可項目が **0 件**になっている（重複するグループ同士で別々の `whitelist` を書いた場合によく起きます）。
- **影響：** 該当する対面で、プレイヤーがそのカテゴリの装備を一切選べなくなります。
- **対処法：** `affected.blockedBy` を確認し、重複し得るグループでは `blacklist` を使う、ホワイトリストの共通部分を調整する、あるいは必要な例外を追加してください。

### `overruled_team_limit`

- **重要度：** 警告
- **発生条件：** グループファイルまたはキラー別ファイルの `team_constraints` やキラースロット上限（`killer.max_perks`、`killer.max_power_addons`）に、より広いスコープ（グループにとっては共通ルール、キラーにとっては共通ルールや所属グループ）より**緩い（大きい）**値が書かれている。
- **影響：** 上限はスコープをまたいで厳しい値のみが採用されるため、緩い値は効力を持ちません。
- **対処法：** グループやキラー別ファイル側の緩い指定を削除するか、より広いスコープ側の上限を緩めるか、特定キラー・グループだけパーク重複上限を緩和したい場合は広いスコープ側の `perk_repetition_overrides` に `except:` を記述してください（なお、**同一ファイル内**であれば、他のスコープにさらに厳しい制限がない限り、`perk_repetition_overrides` にそのファイルの `max_perk_repetition` より大きい値を書くことは可能です）。

### `unsatisfiable_requirement`

- **重要度：** 警告
- **発生条件：** 1 体以上のキラー対面において、`require`（装備必須ルール）を有効なルール下で満たすことが不可能になっている。たとえば：
  - `require` の候補がすべて別スコープのルールやプール制限で禁止・プール外になっている。
  - サバイバー側の必要人数 `count` が `max_survivors`、有効なパーク重複上限、`item_type_caps`、`max_perks_per_survivor`、または `max_total_perks` を超えている。
  - キラー側の必須ルールが要求する枠数が `killer.max_perks` / `killer.max_power_addons`（またはオファリング 1 枠などの上限）を超えている。
- **影響：** 矛盾を解消するまで、該当する対面では合法なビルドを組めなくなります。
- **対処法：** `count` を下げる、`require` または競合している禁止・上限ルールに対象キラー／グループの `except:` を追加する、あるいは競合している人数・スロット上限を引き上げてください。

---

## 情報詳細

対応は不要です。CLI・MCP ツール・API では `severity: info` になります。

### `whitelist_narrowed`

- **重要度：** 情報
- **発生条件：** `whitelist` の一部の項目が、対象キラーの一部（全員ではない）で他のルールにより禁止されている。`general.yaml` にどこかで使える項目をすべて書き、各グループファイルで絞り込むという、ホワイトリストの通常の重ね方で発生します。
- **表示内容：** ホワイトリストごとに 1 件です。`affected.entities` に禁止された項目、`affected.killers` に該当キラー、`affected.blockedBy` に原因の制限が入ります。
- **対応：** 意図した絞り込みなら何もする必要はありません。特定のキラーで最終的に何が使えるかは `rbd explain` または `explain_killer_rules` で確認できます。

### `addon_item_banned`

- **重要度：** 情報
- **発生条件：** `item_addons` のホワイトリストや例外でアドオンを許可しているが、対象となる**すべての**キラーで、その種別のアイテムが 1 つも許可されていない。アイテムの禁止は、アイテムのルールによるものと、`item_type_caps` の上限 `0` によるものの両方が該当します。ホワイトリストに書いたレアリティは、ほかに許可されるアドオンがない場合に報告します。
- **影響：** 装着できるアイテムがないため、そのアドオンは最終的なルールで**禁止**になります。
- **表示内容：** リストごとに 1 件です。`affected.entities` にアドオン、`affected.killers` に該当キラー、`affected.blockedBy` にアイテムを禁止しているルールが入ります。
- **対応：** その種別を意図して禁止しているなら何もする必要はありません。使わせたい場合は、その種別のアイテムを許可してください。

### `redundant_ban`

- **重要度：** 情報
- **発生条件：** グループファイルやキラー別ファイルの `blacklist` の項目、`ban_rarities` のレアリティ、組み合わせ禁止が、対象となるすべてのキラーで、より広いスコープ（`general.yaml`、キラー別ファイルにとっては所属グループも）によりすでに禁止されている。レアリティはそのアドオンがすべて禁止済みの場合、組み合わせは広いスコープに同じ組み合わせがある場合が対象です。`except` 付きの項目と、グループ同士で重複する禁止は対象外です。
- **影響：** 今のところ何も変わりません。広いスコープ側の禁止を外すと効力を持ちます。
- **対応：** 削除するか、広いスコープ側が変わっても禁止を残したい場合はそのままにしてください。

### `former_name`

- **重要度：** 情報
- **発生条件：** パークが以前のゲームバージョンの英語名で書かれている。メッセージに現在の名前とスラッグを示します。略称などの別名は対象外です。
- **影響：** ありません。旧名も引き続き使えます。
- **対応：** 現在のゲームの表記に合わせたい場合は書き換えてください。
