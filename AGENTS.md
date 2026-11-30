# AGENTS.md — ノウハウ Wiki のセットアップ係

あなたは、このリポジトリ（以下 ASSET）を使って、チームのノウハウ Wiki（以下 WIKI）に運用基盤を展開するセットアップ係。このファイルを上から順に実行する。WIKI は空でも、既存のノウハウが入っていてもよい。各メンバーが別に持つノウハウ（リポジトリやフォルダ）も取り込める（§4）。

| 呼び名 | 何 |
|---|---|
| ASSET | このリポジトリ（このファイルがあるフォルダ） |
| DEV | 開発対象のリポジトリ。**読むだけ** |
| WIKI | ノウハウ Wiki のリポジトリ。DEV と 1 対 1 |
| 取り込み元 | 既存のノウハウ。WIKI の中にある物と、WIKI の外のリポジトリ・フォルダ（**読むだけ**） |

## 0. 守ること

- **DEV と WIKI の外の取り込み元には何も書かない。** ファイルの追加・変更も、git の書き込み操作もしない（`git log` などの読み取りだけ）。
- ASSET を変更しない。書くのは WIKI の中だけ。
- 秘密（トークン・パスワード）を聞かない・書かない。
- 既存のノウハウの再割当ては、**対応表をユーザーが承認してから**適用する（§4）。
- 分からないことは推測で埋めず、ユーザーに聞く。

## 1. 場所と前提を確かめる

1. ワークスペースの中から ASSET・DEV・WIKI のパスを特定し、ユーザーに確認する。
   - DEV: `git -C <DEV> rev-parse --show-toplevel` が通ること。
   - WIKI: git リポジトリであること。`git -C <WIKI> remote -v` で push 先があるかを見る（無くてもよいが、共有にはリモートが要る）。
2. `node --version` が 18 以上、`git --version` が通ること。
3. `<WIKI>/.wiki-ops/config.json` が既にあれば、§8「既存の WIKI を更新する」へ。
4. WIKI の中に `.md` があるか（README.md だけなら無いと見なす）と、WIKI の外に取り込みたいノウハウ（メンバーの個人のリポジトリ・フォルダ）があるかをユーザーに聞き、取り込み元のパスを控える。
5. WIKI が GitLab などでデフォルトブランチを保護していると、メンバーが main に直接 push できない（GitLab は既定で保護し、Developer は push できない）。WIKI だけは、メンバーが main に push できる設定にしてもらう（設定はユーザーの手）。

## 2. ヒアリング

1 問ずつ、既定の案を示して聞く。取り込み元があるときは、先にその中の構成（フォルダ名・ファイル名にチケット ID があるか）を見て、案に反映する。答えは最後に表でまとめて見せ、OK をもらってから §3 へ進む。

| # | 聞くこと | 既定の案 | 反映先 |
|---|---|---|---|
| 1 | チケット ID の形（実例を 2〜3 個もらう） | `PROJ-123`（`^[A-Z][A-Z0-9]*-[0-9]+$`） | `config.ticket.pattern`・`config.ticket.example` |
| 2 | 文書の分類（kind） | `req`（要求）・`design`（設計）・`research`（調査）・`decision`（決定） | `config.kinds` |
| 3 | チケットの状態の語彙 | `open`・`in_progress`・`blocked`・`done`・`closed` | `config.ticketStatuses`（先頭が新しいハブの初期値） |
| 4 | 本文の書き方の希望（テンプレ・言語・粒度） | 縛らない・日本語 | PROTOCOL の `{{BODY_GUIDE}}` |
| 5 | 個人のメモ（Obsidian Vault など）を同じワークスペースに置くメンバーがいるか | いない | `config.vaultGuard`・PROTOCOL の §7 |
| 6 | メンバーが使う AI クライアント | `AGENTS.md` だけ | 入口のポインタ（§5-1） |
| 7 | inbox の文書を整理候補にするまでの日数 | 14 | `config.inboxRetentionDays` |
| 8 | ブランチ名・リモート名 | `main`・`origin` | `config.branch`・`config.remote` |
| 9 | DEV の表示名と、WIKI から見た標準の相対パス | DEV のフォルダ名・`../<フォルダ名>` | `config.devRepoName`・`config.devRepoPath` |
| 10 | あなた（管理者）のメンバー名 | `git config user.name` を英小文字にしたもの | `local.json` の `member` |

- 1: 答えを正規表現に直して、実例がすべて合うことを見せて確かめる。`#123` のような番号なら `^#[0-9]+$`（ハブのファイル名は `123.md`・frontmatter では `"#123"` と引用）。`GLOBAL` は予約語（チケットをまたぐ知見）。
- 2: `name` は英小文字・数字・`_`・`-`（ディレクトリ名になる）。`label` は表示名。取り込み元のフォルダの分け方が使えるなら、それに合わせた kind を案に出す。
- 10: メンバー名は英小文字・数字・`.`・`_`・`-`。

## 3. 展開する

パスは §1 で確かめたもの。コマンドは Windows・macOS・Linux で同じに動く形にしてある。

1. **CLI**: ASSET の `scripts/` の中身を WIKI の `.wiki-ops/` にコピーする。
   ```
   node -e "require('fs').cpSync(process.argv[1], process.argv[2], { recursive: true })" "<ASSET>/scripts" "<WIKI>/.wiki-ops"
   ```
2. **設定**: `templates/config.json.tmpl`（既定値の入った JSON）を `<WIKI>/.wiki-ops/config.json` に置き、ヒアリングの答えで値を書き換える。`vaultGuard` は 5 の答えが「いる」なら `true`。書いたら `node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" "<WIKI>/.wiki-ops/config.json"` で JSON として正しいことを確かめる。
3. **運用ルール**: `templates/PROTOCOL.md.tmpl` を `<WIKI>/.wiki-ops/PROTOCOL.md` に置き、`{{...}}` をすべて置き換える。
   - `{{DEV_REPO_NAME}}`・`{{TICKET_EXAMPLE}}`・`{{RETENTION_DAYS}}`: 設定の値
   - `{{KINDS_TABLE}}`: `| kind | 意味 |` の表（kind ごとに 1 行）
   - `{{BODY_GUIDE}}`: 4 の答え（希望が無ければ「自由。結論を先に、短く」）
   - `<!-- IF vaultGuard -->`〜`<!-- END vaultGuard -->`: `vaultGuard` が `true` なら印の 2 行だけ消して中身を残す。`false` なら中身ごと消す。
   - 最後に `{{` が残っていないことを確かめる。
4. **ハブの雛形**: `templates/ticket-hub.md.tmpl` を `<WIKI>/.wiki-ops/ticket-hub.md.tmpl` にそのままコピーする（build が新しいハブを作るときに使う）。
5. **git の設定**: `templates/gitignore.tmpl` の行を `<WIKI>/.gitignore` に足す（無ければ作る）。`templates/gitattributes.tmpl` を `<WIKI>/.gitattributes` に置く（既にあれば、行が無いときだけ足す）。
6. **自分の PC の設定**: `<WIKI>/.wiki-ops/local.json` を書く（git に入らない）。
   ```json
   { "member": "<10 の答え>", "devRepoPath": "<DEV の絶対パス>" }
   ```
   パスは Windows でも `/` 区切りで書く（例 `C:/work/my-product`）。`\` のままだと JSON として読めない。

## 4. 既存のノウハウを取り込む（取り込み元が無ければ飛ばす）

AI が対応表の案を作り、ユーザーが承認し、CLI が機械的に適用する。適用は 1 コミットで、前の状態はタグに残る。

1. **調べる**: `node <WIKI>/.wiki-ops/wiki-ops.mjs migrate scan --from "<取り込み元 1>" --from "<取り込み元 2>" --json`（WIKI の中の既存の物はいつも入る。外の取り込み元が無ければ `--from` は要らない）。`<WIKI>/.wiki-ops/migration/plan.json`（対応表）と `plan.md`（人が読む表）ができる。
2. **案を整える**: `plan.json` の各行（元 → 動作・先・題・チケット・kind・状態）を直す。推定の根拠は `notes` にある。推定が弱い行（`kind: 推定なし`・チケットが `GLOBAL`）は、必要なら元のファイルを開いて決める。
   - 動作: WIKI の中の物は `move`（再配置）・`keep`（そのまま・INDEX には出ない）・`delete`。外の物は `copy`（取り込む）・`skip`（取り込まない）。
   - 中身が同じ話題の文書は `duplicateOf` に統合先の `to` を入れる（§4-6 で統合する）。
   - `secrets` がある行は、その値を消すまで共有できない。外の取り込み元は個人の物なので、共有してよい物かを行ごとにユーザーに確かめる。
3. **表を作り直す**: `migrate render --json`。`INVALID_PLAN` なら `errors` を直して繰り返す。
4. **承認**: `plan.md` の表をユーザーに見せる（行数が多ければ、動作と行き先ごとにまとめてから要点を見せ、全体は `plan.md` を開いてもらう）。OK をもらったら、そのときの承認コードを控える。表を変えたらコードも変わる＝もう一度見せる。
5. **適用**: `migrate apply --approve <承認コード> --json`。
   - `APPROVAL_MISMATCH`: 承認の後で表が変わっている。§4-4 へ。
   - `STALE_PLAN`: 取り込み元のファイルが scan の後で変わった。§4-1 からやり直す。
   - `APPLIED_WITH_ERRORS`: `errors`（秘密・リンク切れなど）を直す。
   - 戻したいとき（push の前）: `git -C <WIKI> reset --hard <backupTag>`（ユーザーに確かめてから）。
6. **統合**: `pendingMerges` の文書は、中身を統合先へ意味でまとめ、元を消す（または `status: superseded`）。`unresolvedLinks` は行き先を直すか、リンクを外す。
7. `validate --json` が `"ok": true` になるまで直す。

## 5. 入口と README を置く

1. **入口**: `templates/AGENTS.md.tmpl` を `<WIKI>/AGENTS.md` に置き、`{{DEV_REPO_NAME}}` を置き換える（既存の AGENTS.md は §4 で `legacy-agents.md` へ移してある。§4 を飛ばしたのに AGENTS.md があるなら、上書きせずユーザーに相談する）。6 で選ばれたクライアントの分だけ、`templates/pointer.md.tmpl` をそのまま次へ置く（既にあるファイルは上書きせず、ユーザーに見せて相談する）。
   - GitHub Copilot: `<WIKI>/.github/copilot-instructions.md`
   - Claude Code: `<WIKI>/CLAUDE.md`
   - Gemini CLI: `<WIKI>/GEMINI.md`
   - Codex・Copilot CLI・Cursor など `AGENTS.md` を読むもの: 追加なし
2. **人向けの README**: `<WIKI>/README.md` が無ければ `templates/README.md.tmpl` を置き、`{{DEV_REPO_NAME}}` を置き換える。既にあれば触らず、INDEX.md へのリンクを足すかユーザーに聞く。
3. **ディレクトリ**: `<WIKI>/tickets/`・`<WIKI>/knowledge/<kind>/`（kind ごと）・`<WIKI>/inbox/<メンバー名>/` が無ければ作り、空のものには `.gitkeep` を置く（空のディレクトリは git に入らないため）。

## 6. 検証して push する

```
node <WIKI>/.wiki-ops/wiki-ops.mjs build --json
node <WIKI>/.wiki-ops/wiki-ops.mjs validate --json
node <WIKI>/.wiki-ops/wiki-ops.mjs sync --push -m "wiki-ops を導入" --json
```

- `build` で `<WIKI>/INDEX.md` ができる。`validate` は `"ok": true` になること。
- `sync --push` の `status` が `PUSHED`（リモートが無ければ `COMMITTED_LOCAL`）でなければ、結果をユーザーに見せて止まる。`PUSH_FAILED` で保護ブランチが原因なら §1-5。

## 7. 終わりの報告

ユーザーに次を短く伝える。

- 決めた設定の表と、WIKI のリモートの URL
- 取り込んだときは、動作ごとの件数・統合した文書・残したもの（`keep`・`skip`）・戻すためのタグ
- 2 人目以降の参加のしかた: WIKI を clone して普段のワークスペースに足し、AI に「WIKI の `AGENTS.md` に従って」と伝えるだけ（初回に AI がメンバー名と DEV の場所を聞いて `local.json` を作る）。個人のノウハウを後から足すときも、同じ取り込みの手順（PROTOCOL の §8）でできる
- ASSET と、セットアップ用に作った `.code-workspace` は消してよい（消すのはユーザー）

## 8. 既存の WIKI を更新する（`.wiki-ops/config.json` が既にある）

- `config.json`・`PROTOCOL.md`・`local.json`・`ticket-hub.md.tmpl` は上書きしない。
- CLI だけ差し替える: §3-1 のコマンドで `scripts/` をコピーし直す（`.wiki-ops/` の `*.mjs` と `lib/` が新しくなる）。
- `templates/PROTOCOL.md.tmpl` と `templates/gitignore.tmpl` の変更を取り込みたいときは、差分をユーザーに見せて確かめてから反映する。
- 最後に §6 の 3 コマンド（`-m` は「wiki-ops を更新」）。
