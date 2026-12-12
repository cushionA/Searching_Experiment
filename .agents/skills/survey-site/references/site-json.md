# site.json の書き方

検証は `experiments/survey-site/shared/crawl-site.ts`。以下のパスは `experiments/survey-site` からの相対パス。

調査の site.json は、設計書の改訂（11/20）より前の形（`G{グループ}-{連番3桁}` のコード、`groupNo`、`enabled`）で書く。検査の道具（`survey/results.ts` の `loadSiteDef`）が、読むときに今の項目名（`isEnabled`・`isFirstCrawlBaseline`）へ読み替え、`groupNo` を除いて検証する。本番の `C-{連番3桁}` のコードへの付け替えは、調査の外で行う。

## ひな形

```json
{
  "code": "G1-001",
  "name": "（SITE_NAME）",
  "publisherOrder": 10,
  "url": "（SITE_URL）",
  "groupNo": 1,
  "enabled": true,
  "seeds": [{ "url": "（seed の URL をそのまま）", "format": "html" }],
  "browser": "axios",
  "proxy": "internal",
  "list": {
    "item": "ul.news-list > li",
    "articleLink": "a",
    "title": "a",
    "date": ".date",
    "nextPage": "a.next"
  },
  "detail": {
    "title": "h1",
    "body": ["div.article-body"],
    "exclude": [".related", ".share"]
  }
}
```

- `browser` は `axios`、`proxy` は `internal` が基本。実験版は Node.js の fetch と環境のプロキシ設定を使う。`playwright`・`patchright`・`waitFor`・`nimble`・`handler`・`watchPdfContent` は未対応
- 使わない項目は書かない（空の文字列や null を入れない）
- seed が rss だけのサイトは、`list` を省いてよい。一覧ページとフィードを比べたいときだけ `list.articleLink` などを書く

## 一覧（`list`）

| 項目 | 選び方 |
|---|---|
| `item` | 記事1件分の行。`title`・`date`・`rowAsArticle` のどれかを書くなら必須。1行に記事が1件だけ入る要素を選ぶ。行の中に入れ子の `li` があるときは、`ul.news-list > li` のように直下の子に絞る（入れ子の `li` まで行として数えないため） |
| `articleLink` | `item` の中の相対セレクタ。行の中の最初に合うリンクが記事の URL になる。`item` を書かないときは、ページ全体から記事のリンクだけに合うセレクタにする |
| `title` | `item` の中の相対セレクタ。省くとリンクの文字列を使う。新着の判定は「URL とタイトルの組」なので、日によって変わる文字（「NEW」の印、閲覧数）を含めない |
| `date` | `item` の中の相対セレクタ。日付の文字列だけを含む要素にする。日付が行の直下の文字列にあって要素で指せないときは `:scope`（行そのもの。行の文字列全体から日付を読むので、題に日付らしい文字があると誤ることがある） |
| `dateBefore` | 日付が行の外にある一覧（`dt` 日付 + `dd` リンク、日付の見出しの下に行が並ぶ）で書く。ページ全体でこれに合う要素のうち、行より前にある最後の要素を日付にする。行の中に `date` の要素があれば、そちらを先に使う（下の「一覧の形ごとの書き方」） |
| `allLinks` | `true` で、行の中の `articleLink` に合うリンクをすべて記事にする。1行に複数の資料のリンクが並ぶ一覧だけで書く |
| `keepFragment` | `true` で、`#` の後ろだけが違う URL を別の記事にする。一覧が同じページの節をアンカーで指すときだけ書き、`detail.fragmentSection` と組で使う |
| `rowAsArticle` | `true` で、行そのものを1件の記事にする（記事ページを取得しない）。リンクのない節が並ぶページと、1行に案件名と PDF が並ぶ一覧で書く。`articleLink` は要らない |
| `pageAsArticle` | `true` で、seed のページ全体を1件の記事にする（個別ページ）。タイトル・本文は `detail.title`・`detail.body`（必須）・`detail.exclude` で読み、本文を確認する。`articleLink`・`item` は要らない。見出し・リンクごとに記事を分けない。フラグメントで別のお知らせを指す一覧や、日付つきのお知らせの行が並ぶページには使わない。本文の入れ物は、アクセス数・当日の日付など毎日変わる要素を含まないものにする（あれば `detail.exclude`） |
| `childLists` | seed を入口のページとして読む。セレクタに合うリンク（`href` を持つ `a`）を子の一覧ページとして辿り、子のページを、この `list` のほかの項目（`item`・`articleLink` など）で読む。入口のページ自体は記事にしない。部会・検討会など、入口に一覧が増える構成で、子のページが同じ `list` で読めるときだけ書く（子のページごとに構造が違うときは、seed を分けるか、セレクタをカンマで併記する）。入口の `list` と子の `list` は同じ seed の `list` なので、入口のセレクタ以外は子のページに合わせて書く |
| `maxChildLists` | `childLists` のとき、辿る子のページの上限。1〜100、既定 30 |
| `followRowLinks` | `rowAsArticle` と組で、`true` のとき、`articleLink` に合うリンクのある行は、普通の記事として記事ページ（PDF を含む）を取る。リンクのない行だけを行の文字列の記事にする。リンクのある行とない行が混ざる一覧で書く。多くの行が同じページを指す一覧（2件目以降が同じ URL として落ちる）では書かない |
| `articleUrlPattern` | 記事の URL に合う正規表現。行の中に記事でないリンク（カテゴリ、タグ、外部の保存先や SNS）が混ざるときだけ書く。書いたら、除いたリンクの実例と理由を `_status.json` の `notes` に残す（SKILL.md の「除外の理由を残す」） |
| `articleUrlSource` | 記事の URL を読む元。既定は `href`。`onclick` は onclick の JavaScript の中のパス（e-Gov パブリック・コメント）。実験版の `data-href` は同名の属性から読む。外部クローラとの互換性は要確認。`srcParam` は `href` の中の `src=` の値（アプリが記事の本体を iframe に読み込むサイト。日銀金融研究所の `/page=6&src=/jp/…`） |
| `nextPage` | 次のページへのリンク（`href` を持つ `a`）。ページ送りがなければ書かない |

記事として採るのは、`item`・`articleLink` に合うリンクで、ホストは問わない（一覧と別のホストにある記事も取る）。メニューやフッターのリンクまで合ってしまうセレクタは、`item` を記事の一覧の入れ物の中に絞って直す。別のホストの記事は、ページの構造が一覧のサイトと違うことが多いので、`detail` が見本の記事で通るかを検査で確かめる。

## 記事ページ（`detail`）

| 項目 | 選び方 |
|---|---|
| `title` | 記事の見出しだけに合うセレクタ。サイト名やパンくずを含めない |
| `body` | 本文の入れ物。複数書くと、文書の順に結合される。入れ子の要素を両方書かない（記事によってレイアウトが違い、どちらか片方だけが合う入れ物を並べるのはよい）。見出し（`detail.title` の要素）や日付の行を含まない入れ物を選ぶ。本文だけの入れ物がなく、見出しごと囲む要素しかないときは、その要素を `body` にして、見出しと日付の行を `exclude` に書く |
| `exclude` | `body` の中から除く部分（関連記事、共有ボタン、問い合わせ先の定型文など）。本文の先頭にある日付・発行元の行も、本文ではないので必ず除く。専用のクラスがなければ、位置やスタイルで指す（例：`div[style*='text-align']:first-child`）。`notes` に書いて済ませない。除きすぎて本文が消えていないかを、検査の本文の文字数で確かめる |
| `date` | 一覧で日付が取れないときに書く |
| `pdfLinks` | 既定（`a[href$=".pdf" i]`）で拾えないときだけ書く |
| `fragmentSection` | `true` で、記事の URL に `#` があるとき、その id の要素（なければ同じ name の `a` の親）から、同じタグの次の要素の手前までを記事にする。`list.keepFragment` と組で使う。`title`・`date` は節の中で探し（`date` がなければ節の先頭の要素の文字列）、本文は節から `exclude` を除いたもの（`body` は使わない） |

## 一覧の形ごとの書き方

今の書き方（`item` の行の中にリンク・タイトル・日付）で読めない一覧は、次の項目で読む。どれも、書かなければ今までと同じ動きになる。

| 一覧の形 | 書き方 |
|---|---|
| 行を包む要素がなく、`dt` に日付・`dd` にリンク | `item` を `dl.news > dd`、`dateBefore` を `dl.news > dt` |
| 日付の見出しの下に、その日の行が並ぶ | `item` を行、`dateBefore` を見出し（`#news h3` など） |
| 行そのものがリンク（`<a class="item" href=…><time>…</time><span>題</span></a>` が並ぶ） | `item` を行の `a`、`articleLink: ":scope"`（行そのもの）、`title` と `date` を行の中の要素にする。`articleLink` に `:scope` を書くときは `item` が必須 |
| 日付が行の直下の文字列（`<li><a>題</a>(2026年11月20日)</li>`） | `date: ":scope"` |
| 1行に複数のリンク（議事録と資料が同じ行に並ぶ） | `allLinks: true`。タイトルはそれぞれのリンクの文字列、日付は行の日付を共有する（`title` は使わない） |
| 一覧が同じページの節をアンカー（`index.html#t1116`）で指す | `list.keepFragment: true` と `detail.fragmentSection: true`。`detail.title` は節の見出し（`h3` など）にする |
| 一覧のない個別ページで、記事へのリンクが並ぶ | 今の書き方で読める。`articleLink` を本文の入れ物の中の `a`（`#main a` など）にし、ページ内リンク・ナビゲーションは `articleUrlPattern` で除く |
| 一覧のない個別ページで、リンクのない節（見出し・日付・本文）が並ぶ | `rowAsArticle: true`。`item` を節の始まり（見出し）、`title` を見出し、`date` を日付の要素にする。行は `item` の要素から、同じタグの次の要素の手前まで（行を包む要素があれば、その要素だけ） |

- `dateBefore` は、一覧の外の要素（サイドバーの日付、フッターの更新日）に合わないよう、一覧の入れ物から書く（`dl > dt` ではなく `#news dl.list > dt`）。最初の行より前に一覧の外の日付があると、その日付が付く
- `keepFragment`・`rowAsArticle` の記事は、同じページの URL を持つので、画面に「同じ URL の過去記事あり」の印が出る。節の見出しが同じまま中身だけ更新されるページ（「（令和8年9月8日更新）」の文字だけが変わる）は、その文字を含む要素を `title` にする。見出しだけだと、更新しても新しい記事にならない。`rowAsArticle` の行は、日付（`list.date`・`list.dateBefore`）が読めれば比較用タイトルが `YYYY-MM-DD 題` になるので、日付を替えて載せ直した行は新しい記事になる。日付も題も同じまま中身だけ変わった行は分からない
- `rowAsArticle` の記事は、行の文字列を本文にし、この実験版では PDF の添付処理を行わない。タイトルが空の行と、同じタイトルの2件目以降は記事にしない。見出しでない節（「過去のお知らせ」のリンクだけ）は、`item` を `h2:not(:last-of-type)` のように絞って除く

## seed ごとに一覧の構造が違うサイト（`seeds[].list`）

seed ごとに `list` の項目を上書きできる。サイトの `list` に、seed の `list` を項目ごとに重ねたものが、その seed（とページ送りの先）の読み方になる。

```json
"seeds": [
  { "url": "https://…/news/index.html", "format": "html" },
  { "url": "https://…/kaigi/index.html", "format": "html",
    "list": { "item": "table.tbl_giji tr", "articleLink": "td a", "title": "td:first-child", "date": "td:nth-child(2)" } }
],
"list": { "item": "ul.arrow > li", "articleLink": "a", "title": "a" }
```

- 1組のセレクタで全部の seed を読めるなら使わない（カンマで並べて1組にできるなら、それが先）
- 項目を消す書き方はない。seed によって使わない項目（`date` など）は、サイトの `list` に書かず、使う seed の `list` だけに書く
- `articleLink` の必須（`title`・`date`・`rowAsArticle` を書くなら `item` の必須）は、重ねた後の `list` で seed ごとに確かめる。サイトの `list` に `articleLink` がなくても、すべての html の seed の `list` にあればよい
- `detail` は seed ごとに分けられない。記事ページの構造が seed で違うなら、セレクタをカンマで並べる

## セレクタの決め方

- id や、意味の分かるクラス名（`news-list`、`article-body`）を優先する。`div:nth-child(3)` のような位置だけのセレクタは、ページごとに崩れるので避ける
- 条件を満たしたセレクタに、念のための絞り込みを足さない。短いほうが、サイトの小さな改修で壊れにくい
- セレクタは seed のすべてと、見本の記事のすべてで通る1組にする
