# バージョンとリリース

[English](releasing.md)

Ready by Daylight のバージョン番号は、Web サイト、API、`rbd` コマンド、MCP サーバー、`@rbd/core` のすべてで共通です。基準はルートの [package.json](../package.json) の `version` です。ほかの場所と食い違うと、CI で実行する `pnpm release:check` が失敗します。

| 対象 | バージョンの確認方法 |
| --- | --- |
| Web サイト、スタジオ | フッター（リリースノートへのリンク付き） |
| API | `GET /api/version` |
| コマンド | `rbd --version`。内訳も見る場合は `rbd version [--json]` |
| MCP | `initialize` の応答の `serverInfo.version` |
| 検証結果 | `rbd validate --json`、`rbd check-builds --format json`、MCP ツール `check_build`、新しいビルドシートのデータに入る `environment` |

`environment` と `GET /api/version` の項目は同じで、`version`、`commit`、`catalogVersion`、`rulesetSchemaVersion` です。`commit` は、ソースから直接実行した場合は `null`、変更のある状態でビルドした場合は末尾が `-dirty` になります。どれも結果を出したソフトウェアの情報です。コンパイル済みルールセット、内容のハッシュ、違反の同一性判定には含めません。そのため、リリースしただけでルールが変更扱いになったり、通知が送られたりすることはありません。

次のものは独立したバージョンを持ち、リリースでは変わりません。

- ゲームデータのカタログ（`catalog_version`。例: `2026.9.30`）
- ルールセットのファイル形式（`schema_version`）とビルドシートのデータ形式（`schemaVersion`）
- 主催者がルールセットに付けるバージョン

## 番号の決め方

対象は、ほかの人が利用の前提にする部分です。`rbd` のオプション、終了コード、JSON 出力、公開 API、MCP ツール、そしてルールの解釈とビルドの判定が該当します。人が読むための文面、Web サイトの見た目、非公開の `@rbd/*` パッケージは対象外です。

| 変更 | 1.0.0 より前 | 1.0.0 以降 |
| --- | --- | --- |
| 破壊的変更: 削除や名前の変更、または同じルールとビルドで判定が変わるもの | **minor**（0.1.4 → 0.2.0） | major |
| 機能追加（JSON 出力への項目追加を含む） | minor | minor |
| 修正 | patch | patch |

JSON 出力を読む側は、知らない項目を無視してください。明らかな不具合で誤っていた判定を直す場合は修正として扱います。主催者がその判定を前提にしていた可能性があれば、破壊的変更として扱います。

破壊的変更の説明は `**Breaking:**` で始め、利用者に必要な対応も書きます。1.0.0 より前は、`major` を指定するとチェックが失敗します。例外は 1.0.0 にするための changeset だけで、説明を `1.0.0:` で始めます。

## 変更を記録する

プルリクエストの中で `pnpm changeset` を実行するか、ファイルを直接書きます（[書式](../.changeset/README.md)）。説明は英語で書きます。利用者に影響しない変更には不要です。

- すべての changeset に `ready-by-daylight` を書きます。
- npm の利用者にも届く変更なら `@ready-by-daylight/cli` も書きます。パッケージにはコア、カタログ、MCP サーバー、スタジオが入っているため、API、ドキュメント、Web サイト専用ページ以外の変更はほとんどが該当します。

CLI を書いた changeset が 1 つもないリリースでは、npm はその番号を飛ばします。たとえば npm 上では 0.2.0 の次が 0.4.0 になることがあり、その場合の 0.4.0 には 0.3.0 の変更も含まれます。

## リリースする

`main` ではバージョンを準備するだけで、何も公開しません。公開は `production` で行います。

| push 先 | 実行されること |
| --- | --- |
| `main` | [Release ワークフロー](../.github/workflows/release.yml)が、`main` 向けの Release PR を作成または更新します。 |
| `production` | これまでどおり Cloudflare が Web サイトと API をデプロイします。Release ワークフローは、コミットにタグを付け、対象のバージョンなら npm へ公開し、GitHub Release を作ります。リリース済みのバージョンなら何もしません。 |

1. changeset を含む変更が `main` にマージされると、ワークフローが `changeset-release/main` からのプルリクエスト（Release PR）を作成または更新します。タイトルでバージョンと npm 公開の有無が分かります（例: 「Release v0.2.0 (website only, not npm)」）。
2. 内容を確認します。npm 公開の有無は `release.json` と `CHANGELOG.md` にも書かれています。ワークフローの実行結果に「is left out」という警告があれば、パッケージのファイルが変わっているのに、CLI を書いた changeset がありません。直すときは `main` の changeset を変更します。Release PR は `main` から作り直されるため、PR のブランチを直接編集しても失われます。
3. Release PR を `main` にマージします。これでバージョンと変更履歴が `main` で確定します。
4. `main` から `production` へのプルリクエストを作ります。チェック **Production release** で、マージすると何がリリースされるかを確認できます。データベースのマイグレーションなど、デプロイに必要な作業は [deployment.md](deployment.md) を見てください。
5. 2 つのブランチの履歴が分かれないよう、マージコミットでマージします。ワークフローが、コミットの検査、npm パッケージの作成と動作確認、タグの作成、npm への公開、GitHub Release の作成を、この順に行います。タグは `production` のマージコミットに付きます。

デプロイとリリースは同じマージから始まりますが、互いを待ちません。デプロイに失敗してもリリースは止まらず、リリースに失敗してもデプロイは取り消されません。

Release PR の CI について: ワークフローが作ったプルリクエストでは、GitHub は承認なしに CI を実行しません。そのため、Release ワークフローがそのブランチで CI を起動します。結果は PR のチェックとして扱われます。チェックが表示されない場合は、PR の **Approve workflows to run** を選ぶか、`gh workflow run ci.yml --ref changeset-release/main` を実行してください。

### production の内容による違い

- **リリース済みのバージョンで、changeset が残っている場合:** Web サイトには変更が反映されますが、リリースはしません。ワークフローの実行結果に警告が出ます。変更は次のバージョンに入ります。
- **未リリースのバージョンで、changeset が残っている場合:** Release PR の後に、別の変更が `main` へマージされています。変更履歴にない変更がパッケージに入ってしまうため、チェック **Production release** とワークフローが失敗し、何も公開しません。Web サイトはそのままデプロイされます。新しい Release PR を `main` にマージしてから、`main` を `production` にマージしてください。
- **新しいバージョンが複数ある場合:** 最後のバージョンだけにタグと GitHub Release を作り、その本文に途中のバージョンの変更も載せます。途中のバージョンは `CHANGELOG.md` にも残ります。途中に npm 公開の対象があり、npm にまだない場合は、次のバージョンの changeset に CLI がなくても、Release PR が次のバージョンを npm 公開の対象にします。

### 途中で止まったとき

**Re-run failed jobs** を選びます。それができなくなっている場合は、次に `production` へ push したときに自動で再開します。ブランチ `production` と同じバージョンを指定してワークフローを手動実行しても再開できます。`main` を選んで手動実行すると、エラーで止まります。何度実行しても安全です。

- 公開より先にタグを作ります。再実行では最新のコミットではなく、必ずタグのコミットを使います。
- npm に同じバージョンがあれば内容を比べます。同じなら公開済みとして先へ進み、違えば停止します。
- 「未公開」と判断するのは、npm が「存在しない」と明確に答えた場合だけです。npm の障害時は停止します。
- GitHub Release は最後に作ります。GitHub Release があり、公開対象なら npm にもそのバージョンがある状態を、リリース完了とみなします。
- 新しいバージョンにタグが付いた後や npm に公開された後は、それより古いバージョンに新しくタグを付けたり、npm へ公開したりしません。

`npm` ジョブが承認待ちの間、後のリリースは待たされます。Release PR の更新とデプロイは止まりません。承認するか、却下してください。

検査に通らないなど、コミット自体に問題がある場合は、次のように対応します。

- **npm にそのバージョンがない場合:** 修正を changeset なしで `main` にマージし、続けて `production` にマージします。タグがあれば削除し、`production` と同じバージョンを指定してワークフローを手動実行します。未リリースの changeset がなければ、`production` の最新のコミットがリリースされます。そのバージョンを飛ばして、次のバージョンをリリースしても構いません。
- **npm にそのバージョンがある場合:** そのリリースを完了させ、修正を次のバージョンとして公開します。問題のあるバージョンには `npm deprecate` で警告を付けられます。

## 最初に一度だけ行う設定

GitHub と npm の画面で行う設定です。リポジトリの内容だけでは変わりません。

1. GitHub → Settings → Actions → General で **Allow GitHub Actions to create and approve pull requests** を有効にします。既定の権限は読み取り専用のままで構いません。
2. GitHub → Settings → Environments で `npm` を作ります。必須レビュアーに自分を追加し、対象ブランチを `production` だけにします。これで npm への公開は毎回承認待ちになります。作らずに実行すると、GitHub が保護のない環境を自動で作ります。
3. 推奨: `v*` タグの更新と削除を禁止するルールセットを作ります。

npm のトークンはどこにも保存しません。GitHub から公開用の認証情報を受け取れる（`id-token: write`）のは `npm` ジョブだけで、このジョブは依存パッケージをインストールしません。

## 初回リリース

このリリースの仕組みを `main` や `production` にマージしただけでは、何も公開されません。バージョンのタグが 1 つもない間は、`production` で手動実行したときだけ 0.1.0 をリリースします。Release PR も作られません。

npm の trusted publisher は、すでに存在するパッケージにしか設定できません。そのため 0.1.0 は人が公開します。公開するファイルはワークフローが作り、npm にあるものが同じ内容かどうかも後で確認します。

1. 上の設定を済ませます。手順 3 でワークフローを待たせるため、`npm` 環境には必須レビュアーが必要です。
2. changeset が残っていないことを確認します。あれば、`main` で説明を `CHANGELOG.md` の `0.1.0` に移して削除します。その後、`main` を `production` にマージします。Web サイトはデプロイされますが、ほかには何も公開されません。
3. Actions → Release → **Run workflow** でブランチ `production` を選び、バージョンに `0.1.0` を入力します。`npm` ジョブが承認待ちになるまで待ちます。
4. 実行結果から成果物 `npm-package` をダウンロードして展開し、npm の組織 `ready-by-daylight` のメンバーとして二要素認証で公開します。

   ```bash
   npm login
   npm publish ./ready-by-daylight-cli-0.1.0.tgz --access public
   ```

5. ジョブを承認します。npm に同じ内容があることを確認し、重ねて公開せずに GitHub Release の作成へ進みます。
6. npm のパッケージ設定で **Require two-factor authentication and disallow tokens** を選びます。

0.1.0 は人が公開するため、provenance（ビルド元の証明）が付きません。以降のバージョンには付きます。

### 初めて自動公開する前に

npm は、設定から 2 日以内に一度も公開に使われなかった trusted publisher を無効にします。そのため、次に npm へ公開するバージョンの準備ができ、`npm` ジョブが承認待ちになっている間に設定します。

```bash
npm trust github @ready-by-daylight/cli --repo shenapse/ready-by-daylight --file release.yml --env npm --allow-publish
```

設定したらジョブを承認します。ファイル名と環境名は完全に一致させてください。`ENEEDAUTH` で失敗した場合は、どちらかが一致していないか、期限が切れています。直してから失敗したジョブを再実行します。

## 手元で試す

```bash
pnpm release:check                      # バージョンの一致と未リリースの changeset を確認
pnpm release:version                    # Release PR と同じ変更を作る（npm に公開済みのバージョンを問い合わせる。Git で元に戻す）
pnpm cli:check                          # npm パッケージの作成、検査、インストール、動作確認
pnpm exec vitest run scripts            # テスト用リポジトリの両ブランチでのリリースと、手元のレジストリへの公開を試す
```
