# @ready-by-daylight/cli

The local tools of [Ready by Daylight](https://ready-by-daylight.shena47.workers.dev/) for people who write *Dead by Daylight* tournament rules: the `rbd` command, an MCP server for AI assistants, and the Review Studio in your browser. No account is needed.

[日本語](#日本語)

```bash
npm install -g @ready-by-daylight/cli    # Node.js 22 or later

rbd init ./my-cup --name "My Cup"        # start a ruleset
rbd validate ./my-cup                    # check it
rbd serve ./my-cup                       # review it at http://localhost:4321/sandbox
rbd mcp ./my-cup                         # MCP server over stdio
rbd export ./my-cup                      # .zip to upload to a project
```

`rbd --help` lists everything. See the [guide](https://ready-by-daylight.shena47.workers.dev/docs/guides/workflows/) for details.

`rbd serve` listens on your computer only. It has no login, and whoever can reach it can edit the files through `/mcp`, so open it to a network only if you trust everyone there.

## Game icons

This package contains no images of the game and downloads none. The Studio shows an emblem with an abbreviation instead, next to the full name or with the name in its tooltip.

- To see your rules with the game's icons, open the exported `.zip` in the [Web Editor](https://ready-by-daylight.shena47.workers.dev/editor). It is read in your browser and not uploaded.
- To have the icons in the local Studio, import an icon pack you have as files. It can be a folder or a single PNG or WebP image, with the game's own file names (`iconPerks_DeadHard.png`, in any folders) or by category and slug (`perks/dead_hard.png`):

  ```bash
  rbd assets import ./my-icons --dry-run    # shows what would be imported
  rbd assets import ./my-icons              # adds to what was imported before
  rbd assets status                         # which icons are missing
  rbd assets remove                         # deletes only what was imported
  ```

`rbd serve --assets-dir <dir>` or `RBD_ASSETS_DIR` selects another folder with the same layout as the imported icons.

## 日本語

*Dead by Daylight* の大会ルールを手元で作成・検証・確認するためのツールです。`rbd` コマンド、AI アシスタント向けの MCP サーバー、ブラウザで開くレビュースタジオが入っています。アカウントは不要です。

```bash
npm install -g @ready-by-daylight/cli    # Node.js 22 以上

rbd init ./my-cup --name "My Cup"        # ルールセットを作成
rbd validate ./my-cup                    # 検証
rbd serve ./my-cup                       # http://localhost:4321/sandbox で確認
rbd mcp ./my-cup                         # stdio の MCP サーバー
rbd export ./my-cup                      # プロジェクトにアップロードできる .zip
```

すべてのコマンドは `rbd --help`、詳しい使い方は[ガイド](https://ready-by-daylight.shena47.workers.dev/docs/ja/guides/workflows/)を参照してください。

`rbd serve` は、初期設定では自分のパソコンからしか開けません。ログイン機能はなく、接続できる人は誰でも `/mcp` からファイルを編集できます。ネットワークに公開するのは、全員を信頼できる場合だけにしてください。

### ゲームアイコン

このパッケージはゲームの画像を含まず、ダウンロードもしません。代わりに名前の略称を入れたアイコンが表示され、正式名称はその横かツールチップで確認できます。

- ゲームのアイコン付きで確認するには、書き出した `.zip` を [Web エディタ](https://ready-by-daylight.shena47.workers.dev/editor)で開きます。ファイルはブラウザ内で読み込まれ、アップロードされません。
- ローカル版スタジオで表示するには、手元にあるアイコンパックを取り込みます。フォルダでも PNG・WebP 画像 1 枚でも構いません。ファイル名は、ゲーム内と同じ名前（`iconPerks_DeadHard.png` など。フォルダ構成は自由）か、カテゴリとスラッグ（`perks/dead_hard.png` など）にします。

  ```bash
  rbd assets import ./my-icons --dry-run    # 取り込まれる内容を確認
  rbd assets import ./my-icons              # 取り込み済みのアイコンに追加
  rbd assets status                         # 不足しているアイコンを確認
  rbd assets remove                         # 取り込んだものだけを削除
  ```

## License

[MIT](LICENSE) for the source code. Bundled packages are listed in `THIRD_PARTY_NOTICES.txt`.

This is an unofficial fan project. It is not affiliated with, endorsed or sponsored by Behaviour Interactive Inc. *Dead by Daylight* and its names belong to Behaviour Interactive Inc. and their respective owners, and the MIT license does not cover them.
