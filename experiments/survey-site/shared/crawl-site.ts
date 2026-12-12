// サイトごとの取得定義（GCS の `sites/{code}.json`）のスキーマ。項目は設計書 03 の 3.2 の表のとおり
// - クローラ（読み込み時の検証）・API（保存時の検証）・SPA（編集フォーム）が、この1つの定義を使う
// - 範囲と選択肢は定数で持ち、画面の入力の上限下限・選択肢にも同じ値を使う
// - 既定値はスキーマに持たせない（保存した JSON を書き換えないため）。
//   省略時の値は CRAWL_SITE_DEFAULTS を使う側が当てる
// - 表にない項目は無視する（検証で落とさない）
import { type } from "arktype";

/** ブラウザの種類（設計書 03 の 4.4）。 */
export const CRAWL_BROWSERS = ["axios", "playwright", "patchright"] as const;
export type CrawlBrowser = (typeof CRAWL_BROWSERS)[number];

/** プロキシの種類（設計書 03 の 4.4）。新しいサイトの初期値は `internal`。 */
export const CRAWL_PROXIES = ["none", "internal", "nimble"] as const;
export type CrawlProxy = (typeof CRAWL_PROXIES)[number];

/** seed の形式。`rss` は RSS / Atom のフィード、`html` は一覧ページ。 */
export const SEED_FORMATS = ["rss", "html"] as const;
export type SeedFormat = (typeof SEED_FORMATS)[number];

/**
 * 一覧の記事 URL を読む元。既定は `href`。
 * `onclick` は、優先順位が href → onclick（`<a href>` でなく onclick で遷移するサイト用）。
 * data-href はこの実験版で追加した属性。外部のクローラ側にも対応が必要。
 * `srcParam` は、href の中に `src=` があり、iframe に読み込むページを src で渡すサイト用。
 */
const ARTICLE_URL_SOURCES = ["href", "onclick", "srcParam", "data-href"] as const;
export type ArticleUrlSource = (typeof ARTICLE_URL_SOURCES)[number];

/** 数値の項目の範囲（両端を含む）。 */
export const CRAWL_SITE_RANGES = {
  publisherOrder: { min: 1, max: 999 },
  seeds: { min: 1, max: 10 },
  listMaxPages: { min: 1, max: 20 },
  listMaxChildLists: { min: 1, max: 100 },
  pdfMaxFiles: { min: 1, max: 10 },
} as const;

/** 省略できる項目の、省略したときの値。 */
export const CRAWL_SITE_DEFAULTS = {
  isFirstCrawlBaseline: true,
  listMaxPages: 5,
  listMaxChildLists: 30,
  detailPdfLinks: 'a[href$=".pdf" i]',
  pdfMaxFiles: 5,
} as const;

/** サイトコードの形式（`C-{連番3桁}`）。手動登録のサイトの `M-{連番3桁}` と区別する。 */
export const SITE_CODE_PATTERN = /^C-\d{3}$/;

const browserSchema = type.enumerated(...CRAWL_BROWSERS);
const proxySchema = type.enumerated(...CRAWL_PROXIES);
const httpUrlSchema = type(/^https?:\/\/\S+$/).describe("http(s):// で始まる URL");
const selectorSchema = type("string > 0");

/** 一覧ページの読み方（記事リンク・タイトル・日付・次のページのセレクタと、行・ページを記事にする指定）。 */
export const listSchema = type({
  "browser?": browserSchema,
  "item?": selectorSchema,
  "articleLink?": selectorSchema,
  "articleUrlSource?": type.enumerated(...ARTICLE_URL_SOURCES),
  "title?": selectorSchema,
  "date?": selectorSchema,
  "articleUrlPattern?": type("string > 0").narrow(
    (pattern, ctx) => isValidRegExp(pattern) || ctx.mustBe("正規表現"),
  ),
  "nextPage?": selectorSchema,
  "maxPages?": intRange(CRAWL_SITE_RANGES.listMaxPages),
  // 以下は設計書の表にない項目（調査で見つけた一覧の形に合わせて足した）
  /** 行の中に `date` がないとき、ページ全体でこのセレクタに合う要素のうち、行より前の最後の要素を日付にする */
  "dateBefore?": selectorSchema,
  /**
   * 日付の文字列に日付が複数あるとき、最も後ろの日付を使う（既定は最初に見つかった書式）。
   * 題に実施日があり、掲載日が末尾の括弧にある一覧用。サイトごとに指定する
   */
  "dateLast?": "boolean",
  /**
   * 行の中の `articleLink` に合うリンクを、すべて記事にする。タイトルはリンクの文字列。
   * `title` もあれば「行の題 リンクの文字列」にする（行の題は `title` に合う要素をすべて並べる。
   * 記事リンクを含む要素は、その要素の地の文だけ）。1行に「議事次第」「資料」が並ぶ会議の表などで、記事を見分けるため
   */
  "allLinks?": "boolean",
  /**
   * タイトルの頭に付ける、行より前にある要素。セレクタごとに、行より前の最後の要素の文字を、書いた順に付ける
   * （行の外の見出し・回の行。`dateBefore` と同じ探し方）
   */
  "titleBefore?": selectorSchema.array(),
  /**
   * 日付の読める行は、比較用タイトルを `YYYY-MM-DD 題` にする。
   * 同じリンク・同じ題のまま日付を替えて載せ直す一覧で、載せ直しを新しい記事にする（フィードにも効く）
   */
  "titleWithDate?": "boolean",
  /** リンクのある表のセルの、列の見出し（`th`）の文字を、タイトルのリンクの文字列の前に付ける */
  "titleColumnHeader?": "boolean",
  /** 一覧の中の同じ URL の判定に、フラグメントも含める（同じページの別のフラグメントを指す一覧） */
  "keepFragment?": "boolean",
  /** 一覧の行自体が告知等のテキストを含み、記事として扱われる場合に使う（記事ページは取得しない） */
  "rowAsArticle?": "boolean",
  /** `rowAsArticle` のとき、`articleLink` に合うリンクのある行は、普通の記事として記事ページを取る */
  "followRowLinks?": "boolean",
  /**
   * seed のページ全体を1件の記事にする（個別ページ）。タイトル・本文・日付は `detail` で読む。
   * 本文（と本文の中の PDF の URL）が変わったら、新しい記事にする
   */
  "pageAsArticle?": "boolean",
  /**
   * seed を入口のページとして読む。セレクタに合うリンクを子の一覧ページとして辿り、
   * 子のページを、この `list` のほかの項目（`item`・`articleLink` など）で読む。入口のページ自体は記事にしない。
   * 部会・検討会が増えても、入口のページに載れば取れる（子のページの構造が同じと見なせるとき）
   */
  "childLists?": selectorSchema,
  /** `childLists` で辿る子のページの上限（入口のページに並んだ順の先頭から）。既定は `CRAWL_SITE_DEFAULTS.listMaxChildLists` */
  "maxChildLists?": intRange(CRAWL_SITE_RANGES.listMaxChildLists),
  /**
   * `pageAsArticle` のとき、本文の中のすべての PDF を一覧の段階で取得し、中身が変わったら新しい記事にする。
   * PDF の URL が変わらないまま差し替えられるサイト用（通常は、URL の増減だけを見る）
   */
  "watchPdfContent?": "boolean",
});
export type CrawlList = typeof listSchema.infer;

/** 一覧の取得の起点（URL と形式）。seed ごとに一覧の読み方を変えたいときは `list` を書く。 */
const seedSchema = type({
  url: httpUrlSchema,
  format: type.enumerated(...SEED_FORMATS),
  /** この seed の一覧の読み方。書いた項目だけ、サイトの `list` の同じ項目を上書きする（`siteForSeed`） */
  "list?": listSchema,
});
export type CrawlSeed = typeof seedSchema.infer;

export const detailSchema = type({
  "browser?": browserSchema,
  title: selectorSchema,
  "date?": selectorSchema,
  "body?": selectorSchema.array(),
  "exclude?": selectorSchema.array(),
  "pdfLinks?": selectorSchema,
  "waitFor?": selectorSchema,
  /** 記事の URL にフラグメントがあるとき、そのフラグメントの内容だけを記事として読む（設計書の表にない項目） */
  "fragmentSection?": "boolean",
  /**
   * 表示用タイトルを、記事ページの `title` ではなく、一覧のタイトルにする（設計書の表にない項目）。
   * 記事ページの見出しだけでは記事を見分けられないサイト（判例の事件名だけで、事件番号がないなど）用。
   * `title` は、検査と、一覧のタイトルが空のときのために残す
   */
  "titleFromList?": "boolean",
});

/**
 * 取得定義のスキーマ。`crawlSiteSchema(json)` の結果が `type.errors` なら検証の失敗。
 * 型の検査に加えて、`narrow` で次を確認する。
 * - seed の URL が、サイトの中で一意である
 * - 一覧から記事ページへ飛ぶ場合、記事リンクのセレクタ（`list.articleLink`）がある
 * - 行の中に日付・タイトルなどがある場合、行のセレクタ（`list.item`）がある
 * - ページ全体を1件の記事にする場合、本文のセレクタ（`detail.body`）がある
 * - PDF の中身を見る指定（`list.watchPdfContent`）は、ページ全体を1件の記事にする場合だけ
 *
 * `list` は seed ごとに設定できるので、確認はサイトの `list` に seed の `list` を重ねたもので行う。
 */
export const crawlSiteSchema = type({
  code: type(SITE_CODE_PATTERN).describe("C-{連番3桁} の形式のサイトコード"),
  name: "string > 0",
  "publisher?": "string > 0",
  publisherOrder: intRange(CRAWL_SITE_RANGES.publisherOrder),
  url: httpUrlSchema,
  isEnabled: "boolean",
  "isFirstCrawlBaseline?": "boolean",
  "handler?": "string > 0",
  seeds: seedSchema
    .array()
    .atLeastLength(CRAWL_SITE_RANGES.seeds.min)
    .atMostLength(CRAWL_SITE_RANGES.seeds.max),
  browser: browserSchema,
  proxy: proxySchema,
  "list?": listSchema,
  detail: detailSchema,
  "pdf?": { "maxFiles?": intRange(CRAWL_SITE_RANGES.pdfMaxFiles) },
  "notes?": "string",
}).narrow((site, ctx) => {
  // seed の URL は、サイトの中で一意（seedUrl として seed の識別に使う）
  const seedUrls = site.seeds.map((seed) => seed.url);
  if (new Set(seedUrls).size !== seedUrls.length) {
    return ctx.reject({ expected: "サイトの中で一意の URL", relativePath: ["seeds"] });
  }

  // 一覧のセレクタは seed ごとに設定できる。
  // サイトの list に seed の list を重ねた list で確かめる
  for (const [index, seed] of site.seeds.entries()) {
    const list = mergeList(site.list, seed.list);
    // 足りない項目は、seed に list があればそこに、なければサイトの list に書くものとして指す
    const at = (key: keyof CrawlList) =>
      seed.list === undefined ? ["list", key] : ["seeds", index, "list", key];

    // 一覧から記事（HTML・PDF）へ飛ぶ場合は、記事リンクのセレクタが必要（行・ページ自体を記事にする場合は不要）
    const readsLinks = list?.rowAsArticle !== true && list?.pageAsArticle !== true;
    if (seed.format === "html" && list?.articleLink === undefined && readsLinks) {
      return ctx.reject({
        expected: "html の seed があるので必須",
        relativePath: at("articleLink"),
      });
    }

    // 一覧の日付・タイトルのセレクタは行の中の相対セレクタで、行そのものを記事にするときも行が要る
    // 記事リンクを `:scope`（行そのもの）にしたときも、行が要る
    const usesRowSelector =
      list?.date !== undefined ||
      list?.title !== undefined ||
      list?.rowAsArticle === true ||
      list?.articleLink?.trim() === ":scope";
    // 個別のページを記事として扱う場合、本文の中身で変化を見るので、本文のセレクタが要る
    if (list?.pageAsArticle === true && (site.detail.body ?? []).length === 0) {
      return ctx.reject({
        expected: "list.pageAsArticle を使うので必須",
        relativePath: ["detail", "body"],
      });
    }
    // PDF の中身を見るのは、ページ全体を記事にする一覧だけ（本文の中の PDF を数えるため）
    if (list?.watchPdfContent === true && list.pageAsArticle !== true) {
      return ctx.reject({
        expected: "list.pageAsArticle と一緒に使う",
        relativePath: at("watchPdfContent"),
      });
    }
    if (usesRowSelector && list?.item === undefined) {
      return ctx.reject({
        expected:
          "list.date・list.title・list.rowAsArticle・list.articleLink の :scope のどれかを使うので必須",
        relativePath: at("item"),
      });
    }
  }

  return true;
});
export type CrawlSite = typeof crawlSiteSchema.infer;

/**
 * seed の一覧の読み方にした取得定義を返す。サイトの `list` に、seed の `list` を項目単位で重ねる。
 * ページ送りの先も、同じ seed の読み方で読む（LIST の meta の `seedUrl` で引く）。
 *
 * @returns seed に `list` がない、または取得定義にない seed の URL のときは、渡した定義そのもの
 */
export function siteForSeed(site: CrawlSite, seedUrl: string): CrawlSite {
  const seedList = site.seeds.find((seed) => seed.url === seedUrl)?.list;
  return seedList === undefined ? site : { ...site, list: mergeList(site.list, seedList) };
}

/**
 * 取得定義から、入口のページの指定（`list.childLists`・`list.maxChildLists`）を除く。
 * 入口のページから辿った子のページを、入口として読み直さないために使う。
 *
 * @param site 取得定義（seed の `list` を重ねたもの）
 * @returns 入口の指定のない取得定義（`list` のほかの項目はそのまま）
 */
export function withoutChildLists(site: CrawlSite): CrawlSite {
  const { childLists: _childLists, maxChildLists: _maxChildLists, ...list } = site.list ?? {};
  return { ...site, list };
}

/**
 * サイトの `list` に seed の `list` を、項目単位で重ねる（同じ項目は seed が勝つ）。
 *
 * @param siteList サイトの `list`
 * @param seedList seed の `list`
 * @returns seed の `list` がなければサイトの `list` そのもの
 */
function mergeList(siteList: CrawlList | undefined, seedList: CrawlList | undefined) {
  return seedList === undefined ? siteList : { ...siteList, ...seedList };
}

/** 両端を含む整数の範囲のスキーマを作る。 */
function intRange({ min, max }: { min: number; max: number }) {
  return type("number.integer").atLeast(min).atMost(max);
}

function isValidRegExp(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}
