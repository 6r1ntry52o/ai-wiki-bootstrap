# ai-wiki-bootstrap

複数人で AI 駆動開発をするチームのための「ノウハウ Wiki」を、開発リポジトリ 1 つにつき 1 つ立ち上げる道具。

各メンバーの AI が出した調査・設計の整理は、共有する仕組みが無いと、同じ調査が各自の手元で何度も繰り返される。このリポジトリは、AI と対話しながらノウハウ Wiki のリポジトリに運用基盤を展開する。展開した後は、このリポジトリを消しても運用が続く。

- 人は、ノウハウ Wiki を GitHub / GitLab などのブラウザで読むだけ。
- Git の操作・コンフリクトの解消・記事の整理は、AI と同梱の CLI（Node.js の標準モジュールだけ）がする。
- 開発者は、普段どおり AI と話すだけ。調べた結果がノウハウ Wiki に貯まり、すぐに他のメンバーの AI が使える。

## 3 つのリポジトリ

| 呼び名 | 何 | 備考 |
|---|---|---|
| `{asset-repo}` | このリポジトリ | セットアップ用。終わったら消してよい |
| `{dev-repo}` | 開発対象のリポジトリ | **読むだけ**。ファイルを 1 つも足さない |
| `{wiki-repo}` | ノウハウ Wiki | `{dev-repo}` と 1 対 1。AI 専用の領域 |

```mermaid
flowchart LR
  subgraph PC_A["メンバー A の PC"]
    AIA["AI"] -->|読む| DEVA["dev-repo"]
    AIA -->|読み書き| WA["wiki-repo"]
  end
  subgraph PC_B["メンバー B の PC"]
    AIB["AI"] -->|読む| DEVB["dev-repo"]
    AIB -->|読み書き| WB["wiki-repo"]
  end
  WA <-->|"sync（rebase → push）"| R[("Git サーバ<br/>wiki-repo の main")]
  WB <-->|"sync（rebase → push）"| R
  H["人"] -->|ブラウザで読む| R
```

## 考え方

- **Single Source of Truth**: 同じ話題は 1 つの文書に統合する。古くなった知見は鮮度検知（`refs` のコミットハッシュと dev-repo の差分）で見つけて直す。
- **Connecting the dots**: チケットごとのハブ（`tickets/<チケット>.md`）を起点に、関連文書・Mermaid の図・相対リンクで辿れる。
- **段階的ロード**: AI は `INDEX.md` → チケットのハブ → 必要な文書の順にだけ読む。全部は読まない。
- **Trunk-Based Development**: 手元で rebase して main に直接 push する。md だけのリポジトリなのでビルドは壊れない。
- **薄いプロトコル**: 固定するのは frontmatter（題・チケット・分類・状態・更新日・参照元）と自動生成の印だけ。本文の書き方はチームが決める。

ノイズ対策とコンテキストの圧縮は、次の考えを参考にした。

- https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f
- https://gist.github.com/rohitg00/2067ab416f7bbe447c1977edaaa681e2
- https://www.deeplearning.ai/the-batch/llms-take-out-the-agents-trash
- https://platform.claude.com/cookbook/tool-use-context-engineering-context-engineering-tools
- https://arxiv.org/html/2509.00740v1
- https://arxiv.org/html/2603.21278v1

## 前提

- Node.js 18 以上・Git
- `AGENTS.md` などの指示ファイルを読む AI エージェント（GitHub Copilot のエージェントモード・Copilot CLI・Claude Code・Codex など）
- Git サーバは何でもよい（GitHub・GitLab・社内の bare リポジトリ）。CI は使わない。
- `{wiki-repo}` は先に作っておく。空でも、既存のノウハウが入ったリポジトリでもよい（下の「既存のノウハウを取り込む」）。
- メンバー全員が `{wiki-repo}` の main に直接 push できること。GitLab は既定でデフォルトブランチを保護していて Developer は push できないので、`{wiki-repo}` だけ許可しておく。

## セットアップ（管理者が 1 回）

### VS Code（GitHub Copilot のエージェントモード）の例

1. 3 つを同じフォルダに clone する。
   ```
   git clone https://github.com/6r1ntry52o/ai-wiki-bootstrap.git
   git clone <dev-repo の URL> my-product
   git clone <wiki-repo の URL> my-product-wiki
   ```
2. 3 つを 1 つのワークスペースで開く（例: `setup.code-workspace`）。
   ```json
   { "folders": [ { "path": "ai-wiki-bootstrap" }, { "path": "my-product" }, { "path": "my-product-wiki" } ] }
   ```
3. Copilot Chat をエージェントモードにして、「`ai-wiki-bootstrap/AGENTS.md` を読んで、ノウハウ Wiki のセットアップを始めて」と頼む。
4. AI の質問に答える（チケット ID の形・文書の分類・本文の書き方・個人のメモを同居させるか・使う AI クライアントなど）。
5. AI が `{wiki-repo}` に展開し、検証して最初の push までする。
6. 終わったら、`ai-wiki-bootstrap` と `setup.code-workspace` は消してよい。

### CLI の AI エージェントの例

3 つを clone した親フォルダで AI の CLI を起動し、同じように「`ai-wiki-bootstrap/AGENTS.md` を読んで、ノウハウ Wiki のセットアップを始めて」と頼む。3 つのフォルダが AI から見えれば、起動のしかたは問わない。

## 個人の Vault・自作のエージェントと一緒に使う

ワークスペースに、自分用の Obsidian Vault など（開発用に自作したエージェントの定義が入っていてもよい）を足したまま、セットアップも普段の運用もできる。

```json
{ "folders": [
  { "path": "ai-wiki-bootstrap" }, { "path": "my-product" }, { "path": "my-product-wiki" },
  { "path": "my-vault" }
] }
```

基盤が**名指しした `{wiki-repo}` にだけ**入るように、次の 4 つで守る。

1. **書く先はユーザーが名指しした WIKI だけ**: セットアップ係は WIKI を推測で選ばない（Vault も git リポジトリのことがある）。Vault は読むだけの 4 つ目の役（PERSONAL）として扱う。
2. **機械で前後に確かめる**: 展開の前に `doctor` で下見し（何も書かない）、展開の後にもう一度確かめる。止まるのは、WIKI に Vault（`.obsidian/` を持つフォルダ）や ASSET を指したとき、WIKI と DEV・Vault が同じか入れ子のとき、DEV・Vault・ASSET に `.wiki-ops/` が入ったとき。Wiki が Vault の中にあるときは警告する。DEV と Vault の `git status` が変わっていないことも比べる。
3. **CLI が置き場所を決める**: `wiki-ops.mjs` は自分が置かれた `{wiki-repo}` を Wiki のルートにする。どのエージェントが、どのフォルダから呼んでも、書く先は `{wiki-repo}` になる（Wiki の外には書かない）。
4. **指示の優先順位をはっきりさせる**: `{dev-repo}` の仕事では Wiki の運用（PROTOCOL）が先。Vault やエージェント自身の決まりは、Vault の中のことにだけ効く。チームで共有してよい開発の知見は Wiki、個人のメモ・TODO は Vault。

**自作のエージェントで頼んでもよい**: セットアップも普段の仕事も、自作のエージェントに「`ai-wiki-bootstrap/AGENTS.md` を読んで…」と頼める。ただし、ターミナル（`node`・`git`）とファイルの編集が使えること。決まった場所にしか書けないエージェントなら、セットアップは既定のエージェントモードで頼む。

**自作のエージェントへの道案内**: セットアップ係は、自作のエージェントの定義（`.github/agents/*.agent.md`・`.claude/agents/*.md`・Vault の `AGENTS.md` など）に足す短い文を見せる。中身は「この Wiki があるときは Wiki の `AGENTS.md` に従う・共有の知見は Wiki に・Vault に写しを作らない」。**足すのは OK したときだけ**。文は `<!-- ai-wiki-bootstrap: … -->` の印で囲むので、後で消すのも作り直すのも簡単。雛形は `templates/personal-agent.md.tmpl`（2 人目以降は `{wiki-repo}/.wiki-ops/` に置いたものを使う）。

## 既存のノウハウを取り込む

チームや各メンバーが、すでに自分の構成でノウハウを書き溜めているなら、この基盤の構成（`knowledge/<kind>/`・チケットのハブ・frontmatter）へ再割当てして取り込める。取り込み元は 2 種類あり、両方を同時に扱える。

- `{wiki-repo}` の中に既にある md: `git mv` で再配置する（履歴が残る）
- 各メンバーが別に持つリポジトリ・フォルダ: 読むだけで、コピーして取り込む（元は変えない）

```mermaid
flowchart LR
  S["migrate scan<br/>（CLI が一覧と推定）"] --> P["対応表の案<br/>（AI が整える）"]
  P --> A{"人が承認<br/>（承認コード）"}
  A -->|OK| X["migrate apply<br/>（CLI が機械的に適用・1 コミット）"]
  A -->|直す| P
  X --> M["重複の統合・リンクの手直し<br/>（AI）"]
  M --> U["sync --push"]
```

- 対応表は 1 ファイル 1 行（元 → 動作・行き先・題・チケット・kind・状態・統合先）。チケットと kind はパス・ファイル名・見出しから推定し、AI が直す。
- 承認した表と違う物は適用されない（承認コード＝表の中身のハッシュ）。scan の後で取り込み元が変わっていても止まる。
- 適用は、`git mv`／コピー → frontmatter を付ける（既存のキーは残す）→ 動かしたファイルへの相対リンクを書き換える → Obsidian の `[[ ]]` を相対リンクに直す → INDEX とハブを作る、を 1 コミットで行う。前の状態は `migrate-backup/<日時>` のタグに残る。
- 秘密の疑いのある行は表に出る。個人のノウハウを共有へ出す前に、行ごとに確かめられる。

セットアップのときは `AGENTS.md` の §4、運用が始まった後にメンバーが持ち込むときは `.wiki-ops/PROTOCOL.md` の §8 の手順で、AI が進める。

## 2 人目からの参加

1. `{wiki-repo}` を clone して、普段のワークスペース（`{dev-repo}` だけ、または個人のメモ＋`{dev-repo}` など）に足す。
2. AI に「`{wiki-repo}` の `AGENTS.md` に従って」と伝える。初回だけ、AI がメンバー名・`{dev-repo}` の場所・個人のフォルダ（あれば）を聞いて `.wiki-ops/local.json`（git に入らない）を作り、`doctor` で確かめる。自作のエージェントがあれば道案内を勧める（上の節）。
3. あとはいつも通り AI と話すだけ。

**AI が `{wiki-repo}` の `AGENTS.md` を自動で読まないとき**: マルチルートのワークスペースで、2 つ目以降のフォルダの指示ファイルを読むかはクライアントによる。読まれないときは、自分の個人の指示（例: VS Code のユーザー単位の指示ファイル・CLI の個人の設定）に「最初に `<wiki-repo のパス>/AGENTS.md` を読み、その運用に従う」と 1 行足す。`{dev-repo}` には足さない。

## 普段のセッション（AI が自動でする）

```mermaid
sequenceDiagram
  participant U as 開発者
  participant AI as AI
  participant W as wiki-repo（手元）
  participant D as dev-repo（手元）
  participant R as Git サーバ
  U->>AI: 質問・指示
  AI->>R: sync --pull（最新を取り込む）
  AI->>W: INDEX.md → tickets/チケット.md → 要る文書だけ読む
  alt Wiki に答えがある
    AI->>D: 実コードで確かめる（stale なら直す）
  else 無い
    AI->>D: 調べる
  end
  AI->>W: inbox/ に書く → 確定したら knowledge/ へ統合
  AI->>R: sync --push（検証 → 再生成 → 1 コミット → rebase → push）
  AI-->>U: 回答
```

## `{wiki-repo}` の中身

```text
{wiki-repo}/
├── AGENTS.md              # AI の入口（.wiki-ops/PROTOCOL.md を読ませる）
├── INDEX.md               # [自動生成] 全チケット・関連図・鮮度・整理候補
├── tickets/<チケット>.md   # 課題のハブ: 現在の状況（AI が書く）＋関連文書と図（自動生成）
├── knowledge/<kind>/      # 確定した知見（Single Source of Truth）
├── inbox/<メンバー>/       # 調査中のメモ（メンバーごとに分けて衝突を避ける）
└── .wiki-ops/             # 運用基盤（人は編集しない）
    ├── config.json        # チームの設定
    ├── PROTOCOL.md        # AI 向けの運用ルール
    ├── ticket-hub.md.tmpl # 新しいハブの雛形
    ├── personal-agent.md.tmpl # 自作のエージェントへの道案内の雛形
    ├── wiki-ops.mjs       # CLI
    └── lib/
```

## 同梱 CLI（`.wiki-ops/wiki-ops.mjs`）

`node .wiki-ops/wiki-ops.mjs <コマンド> [--json]`。`--json` を付けると、AI が読みやすい 1 つの JSON を返す。

| コマンド | 何をする |
|---|---|
| `doctor [--personal <フォルダ>]...` | 置き場所を確かめる（読むだけ）: 基盤が `{wiki-repo}` にだけあり、`{dev-repo}`・個人のフォルダ・ASSET と重なっていないか。展開の前の下見にも使える（ASSET の `scripts/wiki-ops.mjs` から `--root` を付けて呼ぶ） |
| `validate` | frontmatter・相対リンク切れ・コンフリクトの印・秘密（API キー・トークン・秘密鍵）の混入を検査する |
| `build [--check]` | `INDEX.md` 全体と、各ハブの `AUTO-GEN` の間を作り直す（分類別のリンク・Mermaid の図・stale の印） |
| `check-stale` | `refs` のコミットから dev-repo の HEAD までに変わったファイルを参照する文書を一覧する（ハッシュごとに `git diff` を 1 回） |
| `sync --pull` | リモートの最新を取り込む（手元の未コミットの変更は退避して戻す） |
| `sync --push -m "<要約>"` | 検証 → 再生成 → 1 コミット → rebase → push（最大 `--max-retries` 回）。自動生成の部分の衝突は作り直して解く。意味の衝突は `backup/<日時>` ブランチに退避してから、統合用の印を入れて返す（`--abort-on-conflict` なら push せずに止まる） |
| `new` | inbox に frontmatter 入りの新しい文書を作る |
| `refs <パス>...` | dev-repo の今の HEAD で `refs` の行を出す |
| `migrate scan [--from <フォルダ>]...` | 既存のノウハウを一覧にして、対応表の案（`.wiki-ops/migration/plan.json`・`plan.md`）を作る |
| `migrate render` | 直した対応表を検証し、`plan.md` と承認コードを作り直す |
| `migrate apply --approve <承認コード>` | 承認した対応表を適用する（再配置・コピー・frontmatter・リンクの書き換え・1 コミット） |

終了コード: `0` 成功・`1` 失敗（検証の失敗・push の失敗）・`2` 使い方や状態の誤り・`3` コンフリクト（AI の統合待ち）。

## 安全

- 外部パッケージを使わない（`node:*` の標準モジュールだけ）。
- ネットワークの通信をしない。通信は、各自が設定済みの `git` コマンドだけ。
- シェルを経由した実行をしない（`execFileSync('git', [...])` の引数の配列だけ）。
- `{wiki-repo}` の外に書かない（書く前にパスを正規化して確かめる）。`{dev-repo}` には書き込む処理を持たない。
- push の前に秘密の混入を検査して止める。
- rebase の途中や detached HEAD のまま終わらない。衝突したら `rebase --abort` して `backup/` ブランチに退避する。

## このリポジトリを直すとき

```
node --test tests/wiki-ops.test.mjs
```

テストは一時フォルダに bare リポジトリと 2 つの clone を作り、同時の push・衝突と退避・鮮度検知を確かめる。

## ライセンス

[MIT](LICENSE)
