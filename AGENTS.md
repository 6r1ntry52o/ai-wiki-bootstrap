# AGENTS.md — ノウハウ Wiki のセットアップ係

あなたは、このリポジトリ（以下 ASSET）を使って、チームのノウハウ Wiki（以下 WIKI）に運用基盤を展開するセットアップ係。このファイルを上から順に実行する。WIKI は空でも、既存のノウハウが入っていてもよい。各メンバーが別に持つノウハウ（リポジトリやフォルダ）も取り込める（§4）。

| 呼び名 | 何 |
|---|---|
| ASSET | このリポジトリ（このファイルがあるフォルダ） |
| DEV | 開発対象のリポジトリ。**読むだけ** |
| WIKI | ノウハウ Wiki のリポジトリ。DEV と 1 対 1 |
| 取り込み元 | 既存のノウハウ。WIKI の中にある物と、WIKI の外のリポジトリ・フォルダ（**読むだけ**） |
| PERSONAL | ワークスペースに同居する各メンバーの個人のフォルダ（Obsidian Vault など・開発用の自作のエージェントの定義を含むことがある）。**読むだけ** |

## 0. 守ること

- **書く先は、ユーザーが名指しした WIKI だけ。** DEV・PERSONAL・WIKI の外の取り込み元には何も書かない。ファイルの追加・変更も、git の書き込み操作もしない（`git log` などの読み取りだけ）。例外は §7 の道案内で、ユーザーが OK した 1 か所だけ。
- ASSET を変更しない。
- **このセットアップの間は、このファイルの指示を先に守る。** ワークスペースの他の指示（PERSONAL の `AGENTS.md`・自作のエージェントの記録の決まりなど）は、そのフォルダの中のことにだけ効く。食い違って進められないとき（例: 自作のエージェントが決まった場所にしか書けない・ターミナルを使えない）は、そのことをユーザーに伝え、既定のエージェント（Copilot のエージェントモードなど）で続けるかを聞く。セットアップには、ターミナル（`node`・`git`）とファイルの編集が要る。
- 秘密（トークン・パスワード）を聞かない・書かない。
- 既存のノウハウの再割当ては、**対応表をユーザーが承認してから**適用する（§4）。
- 分からないことは推測で埋めず、ユーザーに聞く。

## 1. 場所と前提を確かめる

1. ワークスペースの中から ASSET・DEV・WIKI・PERSONAL のパスを特定し、ユーザーに確認する。
   - **WIKI は、ユーザーが名指ししたフォルダだけ。** 推測で選ばない（個人の Vault も git リポジトリのことがある）。名指しが無ければ、候補を並べて聞く。
   - DEV: `git -C <DEV> rev-parse --show-toplevel` が通ること。
   - WIKI: git リポジトリであること。`git -C <WIKI> remote -v` で push 先があるかを見る（無くてもよいが、共有にはリモートが要る）。
   - PERSONAL: ワークスペースに個人のフォルダ（`.obsidian/` を持つフォルダなど）があれば、そのパスを控える（複数あってよい・無ければ無し）。
2. `node --version` が 18 以上、`git --version` が通ること。
3. **下見**（何も書かない）:
   ```
   node "<ASSET>/scripts/wiki-ops.mjs" doctor --root "<WIKI>" --dev-repo "<DEV>" --personal "<PERSONAL>" --json
   ```
   PERSONAL が複数なら `--personal` を並べ、無ければ付けない。`status` が `OK` でなければ `errors` をユーザーに見せて止まる（WIKI に Vault や ASSET を指している・WIKI が DEV や Vault の中にある、など）。`warnings` に `ROOT_INSIDE_VAULT` があれば、WIKI を Vault の外へ移すか、このまま進めるかを聞く（Vault の中だと、Vault のエージェントの決まりが WIKI にも効くおそれがある）。あわせて、DEV と、git リポジトリの PERSONAL の `git -C <フォルダ> status --porcelain` を控える（§6 で変わっていないことを比べる）。
4. `<WIKI>/.wiki-ops/config.json` が既にあれば、§9「既存の WIKI を更新する」へ。
5. WIKI の中に `.md` があるか（README.md だけなら無いと見なす）と、WIKI の外に取り込みたいノウハウ（メンバーの個人のリポジトリ・フォルダ）があるかをユーザーに聞き、取り込み元のパスを控える。PERSONAL の中身は、ユーザーが取り込み元に選んだときだけ読む。
6. WIKI が GitLab などでデフォルトブランチを保護していると、メンバーが main に直接 push できない（GitLab は既定で保護し、Developer は push できない）。WIKI だけは、メンバーが main に push できる設定にしてもらう（設定はユーザーの手）。

## 2. ヒアリング

1 問ずつ、既定の案を示して聞く。取り込み元があるときは、先にその中の構成（フォルダ名・ファイル名にチケット ID があるか）を見て、案に反映する。答えは最後に表でまとめて見せ、OK をもらってから §3 へ進む。

| # | 聞くこと | 既定の案 | 反映先 |
|---|---|---|---|
| 1 | チケット ID の形（実例を 2〜3 個もらう） | `PROJ-123`（`^[A-Z][A-Z0-9]*-[0-9]+$`） | `config.ticket.pattern`・`config.ticket.example` |
| 2 | 文書の分類（kind） | `req`（要求）・`design`（設計）・`research`（調査）・`decision`（決定） | `config.kinds` |
| 3 | チケットの状態の語彙 | `open`・`in_progress`・`blocked`・`done`・`closed` | `config.ticketStatuses`（先頭が新しいハブの初期値） |
| 4 | 本文の書き方の希望（テンプレ・言語・粒度） | 縛らない・日本語 | PROTOCOL の `{{BODY_GUIDE}}` |
| 5 | 個人のメモ（Obsidian Vault など）を同じワークスペースに置くメンバーがいるか | いない（§1 で PERSONAL があれば「いる」） | `config.vaultGuard`・PROTOCOL の §7 |
| 6 | メンバーが使う AI クライアント | `AGENTS.md` だけ | 入口のポインタ（§5-1） |
| 7 | inbox の文書を整理候補にするまでの日数 | 14 | `config.inboxRetentionDays` |
| 8 | ブランチ名・リモート名 | `main`・`origin` | `config.branch`・`config.remote` |
| 9 | DEV の表示名と、WIKI から見た標準の相対パス | DEV のフォルダ名・`../<フォルダ名>` | `config.devRepoName`・`config.devRepoPath` |
| 10 | あなた（管理者）のメンバー名 | `git config user.name` を英小文字にしたもの | `local.json` の `member` |
| 11 | PERSONAL に開発用の自作のエージェント（`.github/agents/*.agent.md`・`.claude/agents/*.md`・Vault の `AGENTS.md` など）があるか。あれば、そのファイル | 無い | §7 の道案内 |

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
4. **雛形**: `templates/ticket-hub.md.tmpl` と `templates/personal-agent.md.tmpl` を `<WIKI>/.wiki-ops/` にそのままコピーする（前者は build が新しいハブを作るとき、後者は 2 人目以降が自作のエージェントに道案内を足すときに使う）。
5. **git の設定**: `templates/gitignore.tmpl` の行を `<WIKI>/.gitignore` に足す（無ければ作る）。`templates/gitattributes.tmpl` を `<WIKI>/.gitattributes` に置く（既にあれば、行が無いときだけ足す）。
6. **自分の PC の設定**: `<WIKI>/.wiki-ops/local.json` を書く（git に入らない）。
   ```json
   { "member": "<10 の答え>", "devRepoPath": "<DEV の絶対パス>", "personalPaths": ["<PERSONAL の絶対パス>"] }
   ```
   PERSONAL が無ければ `personalPaths` は書かない。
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
node <WIKI>/.wiki-ops/wiki-ops.mjs doctor --json
node <WIKI>/.wiki-ops/wiki-ops.mjs sync --push -m "wiki-ops を導入" --json
```

- `build` で `<WIKI>/INDEX.md` ができる。`validate` は `"ok": true` になること。
- `doctor` は `local.json` の `personalPaths` も使って、基盤が WIKI にだけ入ったことを確かめる（DEV・PERSONAL・ASSET に `.wiki-ops/` が無い・WIKI がそれらの中に無い）。`status` が `OK` でなければ、push せずに `errors` をユーザーに見せる。
- §0 で書かないと決めたフォルダが変わっていないことも見る: DEV と、git リポジトリの PERSONAL は `git -C <フォルダ> status --porcelain` が §1 のときと同じであること。
- `sync --push` の `status` が `PUSHED`（リモートが無ければ `COMMITTED_LOCAL`）でなければ、結果をユーザーに見せて止まる。`PUSH_FAILED` で保護ブランチが原因なら §1-6。

## 7. 自作のエージェントへの道案内（§2 の 11 で「ある」ときだけ）

自作のエージェントは、ふだん自分の決まり（Vault に書く・決まったフォルダに記録する、など）で動く。DEV の仕事で WIKI の運用に従うよう、エージェントの定義に短い道案内を足す。

1. `templates/personal-agent.md.tmpl` の `{{DEV_REPO_NAME}}` と `{{WIKI_PATH}}`（WIKI の絶対パス・`/` 区切り）を置き換えた文をユーザーに見せる。
2. 足す先のファイル（§2 の 11 の答え）と、足してよいかを聞く。**OK をもらったときだけ**、そのファイルの末尾に足す。既に `<!-- ai-wiki-bootstrap: ` の印で囲まれた道案内があれば、その印の間だけを置き換える。ファイルの他の部分は変えない。
3. OK が無ければ書かない。見せた文を、ユーザーが自分で貼れるように渡して終わる。
4. エージェントのファイルが PERSONAL の外（VS Code のユーザー単位の設定など）にあるときも同じ。

## 8. 終わりの報告

ユーザーに次を短く伝える。

- 決めた設定の表と、WIKI のリモートの URL
- `doctor` の結果（WIKI だけに入ったこと）と、§7 の道案内をどこに足したか（足さなかったか）
- 取り込んだときは、動作ごとの件数・統合した文書・残したもの（`keep`・`skip`）・戻すためのタグ
- 2 人目以降の参加のしかた: WIKI を clone して普段のワークスペースに足し、AI に「WIKI の `AGENTS.md` に従って」と伝えるだけ（初回に AI がメンバー名・DEV の場所・個人のフォルダを聞いて `local.json` を作り、自作のエージェントがあれば道案内を勧める）。個人のノウハウを後から足すときも、同じ取り込みの手順（PROTOCOL の §8）でできる
- ASSET と、セットアップ用に作った `.code-workspace` は消してよい（消すのはユーザー）

## 9. 既存の WIKI を更新する（`.wiki-ops/config.json` が既にある）

- `config.json`・`PROTOCOL.md`・`local.json`・`ticket-hub.md.tmpl` は上書きしない。
- CLI だけ差し替える: §3-1 のコマンドで `scripts/` をコピーし直す（`.wiki-ops/` の `*.mjs` と `lib/` が新しくなる）。`personal-agent.md.tmpl` が無ければ §3-4 のとおりコピーする。
- `templates/PROTOCOL.md.tmpl` と `templates/gitignore.tmpl` の変更を取り込みたいときは、差分をユーザーに見せて確かめてから反映する。
- 最後に §6 の 4 コマンド（`-m` は「wiki-ops を更新」）。
