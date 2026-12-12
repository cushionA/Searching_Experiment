// 調査の観測：取得定義のとおりに seed と見本の記事を取得し、取れた値をそのまま記録する（判定はしない。判定は judge.ts）
// - 取得と抽出は実験用の実装を使う。
// - 1件の取得の失敗では止めない。失敗は観測として記録し、残りを続ける
// - seed に list があれば、クローラと同じく、サイトの list に重ねた定義でその seed を読む
// - 入口のページ（list.childLists）は、クローラと同じく子の一覧ページを辿って読み、1つの観測にまとめる
// - 用語：観測 = 1つの URL を取得して取り出した値の記録。見本の記事 = 一覧の先頭から選んだ、記事ページを確かめる対象
import {
  CRAWL_SITE_DEFAULTS,
  type CrawlSite,
  type SeedFormat,
  siteForSeed,
  withoutChildLists,
} from "../shared/crawl-site.ts";
import { expandSeedUrl, fetchPage, type Pages } from "../src/pages.ts";
import { extractFeedItems } from "../src/feed.ts";
import { type ListItem, listDedupeKey, type RowArticle, resolveHttpUrl } from "../src/items.ts";
import { extractArticle, extractListItems } from "../src/selectors.ts";

/**
 * 1サイト分を観測する。seed → フィードと一覧の突き合わせ用の追加の取得 → 見本の記事、の順に取得する。
 *
 * @returns seed・フィードの候補・追加の一覧・見本の記事の観測。取得の失敗は、それぞれの観測の `outcome` に入る
 */
export async function observeSite(request: ObserveRequest): Promise<SiteObservation> {
  const { site, options } = request;
  const visit = createVisitor(request);

  // 1. seed を、取得定義の形式（rss / html）のとおりに読む
  const seeds: ListObservation[] = [];
  for (const seed of site.seeds) {
    const observed = await visit.list({ url: seed.url, format: seed.format });
    seeds.push(
      observed.childListUrls === undefined
        ? observed
        : await observeChildLists(
            observed,
            async (url) => await visit.list({ url, format: "html" }, seed.url),
          ),
    );
  }

  // 2. フィードの候補を読む（一覧ページの <link rel="alternate"> で見つけたものと、引数で指定されたもの）。seed にあるフィードは読み直さない
  const seedUrls = new Set(site.seeds.map((seed) => seed.url));
  const candidateUrls = [...seeds.flatMap((seed) => seed.feedLinks), ...options.feedUrls];
  const feedCandidates: ListObservation[] = [];
  for (const url of new Set(candidateUrls.filter((url) => !seedUrls.has(url)))) {
    feedCandidates.push(await visit.list({ url, format: "rss" }));
  }

  // 3. 引数で指定された一覧ページを読む（seed が rss だけのサイトで、フィードに欠けがないかを比べる相手）
  const extraLists: ListObservation[] = [];
  const canReadHtmlList = site.list?.articleLink !== undefined;
  for (const url of canReadHtmlList ? options.listUrls.filter((url) => !seedUrls.has(url)) : []) {
    extraLists.push(await visit.list({ url, format: "html" }));
  }

  // 4. seed ごとに、一覧の先頭から見本の記事を選んで読む（同じ記事は1回だけ）。
  //    行そのものを記事にした一覧は、記事ページがないので、行から取った値を見本にする
  const articles: ArticleObservation[] = [];
  const visited = new Set<string>();
  for (const seed of seeds) {
    const list = siteForSeed(site, seed.seedUrl).list;
    const samples = seed.items
      .filter((item) => !visited.has(sampleKey(item, list)))
      .slice(0, options.samplesPerSeed);
    for (const item of samples) {
      visited.add(sampleKey(item, list));
      articles.push(
        item.article === undefined
          ? await visit.article({ item, seedUrl: seed.seedUrl })
          : rowArticleObservation(item, item.article, seed.seedUrl),
      );
    }
  }

  return { seeds, feedCandidates, extraLists, articles };
}

/** 見本の記事の重複を除くキー。一覧の中の重複の判定と同じく、節を指す一覧はフラグメント、行を記事にした一覧はタイトルでも区別する。 */
function sampleKey(item: ListItem, list: CrawlSite["list"]): string {
  const key = listDedupeKey(item.url, list);
  return item.article === undefined ? key : `${key}\n${item.listTitleNorm}`;
}

function createVisitor({ site, context, crawlDate }: ObserveRequest) {
  return {
    list: async (target: ListTarget, parentSeedUrl?: string): Promise<ListObservation> => {
      return await observeList({ target, parentSeedUrl, site, context, crawlDate });
    },
    article: async (target: ArticleTarget): Promise<ArticleObservation> => {
      return await observeArticle({ target, site, context, crawlDate });
    },
  };
}

/**
 * 一覧（フィードまたは一覧ページ）を1つ取得し、記事の一覧を取り出す。
 *
 * @returns 取得・解析に失敗したときは `outcome` が `error`、想定内の HTTP エラーは `skipped`。どちらも `items` は空
 */
async function observeList({
  target,
  parentSeedUrl,
  site: siteDef,
  context,
  crawlDate,
}: ListRequest): Promise<ListObservation> {
  // 入口のページから辿った子のページは、入口の seed の読み方（入口の指定を除く）で読む
  const site =
    parentSeedUrl === undefined
      ? siteForSeed(siteDef, target.url)
      : withoutChildLists(siteForSeed(siteDef, parentSeedUrl));
  const fetchedUrl = expandSeedUrl(target.url, crawlDate);
  const base: ListObservation = {
    seedUrl: target.url,
    fetchedUrl,
    format: target.format,
    outcome: "ok",
    status: null,
    error: null,
    rows: null,
    dropped: null,
    items: [],
    nextPageUrl: null,
    loginForm: false,
    feedLinks: [],
  };

  try {
    const isFeed = target.format === "rss";
    const fetched = await fetchPage(context, fetchedUrl, isFeed ? "feed" : "list");

    // 想定内の HTTP エラー（401 / 403 / 404 / 410）：クローラはレコードを出さずに終える
    if (fetched.kind === "skipped") {
      return { ...base, outcome: "skipped", status: fetched.status };
    }

    // フィード：項目の link・title・公開日を使う
    if (isFeed && fetched.kind === "text") {
      return {
        ...base,
        items: extractFeedItems({ xml: fetched.text, feedUrl: fetched.url, site, crawlDate }),
      };
    }

    // 一覧ページ：取得定義の list.* のセレクタで取り出し、落ちたリンクの内訳も数える
    if (!isFeed && fetched.kind === "html") {
      const page = fetched.page;
      const listPage = extractListItems({ page, pageUrl: fetchedUrl, site, crawlDate });
      // 入口のページは、記事を数えず、辿る子のページを返す（子のページの読み取りは observeChildLists）
      if (listPage.childListUrls !== undefined) {
        return { ...base, childListUrls: listPage.childListUrls, loginForm: hasLoginForm(page) };
      }
      return {
        ...base,
        items: listPage.items,
        nextPageUrl: listPage.nextPageUrl,
        rows: listPage.rows,
        dropped: listPage.dropped,
        loginForm: hasLoginForm(page),
        feedLinks: findFeedLinks(page, fetchedUrl),
      };
    }

    return {
      ...base,
      outcome: "error",
      error: `${target.format} として読めません（取得した内容: ${fetched.kind}）`,
    };
  } catch (error) {
    return { ...base, outcome: "error", error: errorMessage(error) };
  }
}

/**
 * 入口のページの観測に、子の一覧ページを順に読んだ結果をまとめる。
 * 行の数・落ちたリンクは子のページの合計、記事は子のページに並んだ順で、同じ記事（URL と比較用タイトル）は1件にする。
 * 子のページの取得に失敗したものは、`error` に集める（記事が1件も取れず、すべて失敗したときだけ、全体を `error` にする）。
 *
 * @param hub 入口のページの観測（`childListUrls` がある）
 * @param visitChild 子の一覧ページ1つを観測する関数
 * @returns 入口の seed の観測。`childListUrls` は、辿った子のページの URL
 */
async function observeChildLists(
  hub: ListObservation,
  visitChild: (url: string) => Promise<ListObservation>,
): Promise<ListObservation> {
  const children: ListObservation[] = [];
  for (const url of hub.childListUrls ?? []) {
    children.push(await visitChild(url));
  }
  const seen = new Set<string>();
  const items = children
    .flatMap((child) => child.items)
    .filter((item) => {
      const key = `${item.urlKey}\n${item.listTitleNorm}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
  const failed = children.filter((child) => child.outcome !== "ok");
  return {
    ...hub,
    outcome: children.length > 0 && failed.length === children.length ? "error" : "ok",
    error:
      failed.length === 0
        ? null
        : `子のページ ${failed.length}/${children.length} 件を読めません: ${failed
            .map((child) => `${child.seedUrl}（${child.error ?? `HTTP ${child.status}`}）`)
            .join("、")}`,
    rows: children.reduce((sum, child) => sum + (child.rows ?? 0), 0),
    dropped: children.reduce<DroppedLinks>(
      (sum, child) => ({
        noLink: sum.noLink + (child.dropped?.noLink ?? 0),
        patternMismatch: sum.patternMismatch + (child.dropped?.patternMismatch ?? 0),
        duplicate: sum.duplicate + (child.dropped?.duplicate ?? 0),
      }),
      { noLink: 0, patternMismatch: 0, duplicate: 0 },
    ),
    items,
    childListUrls: children.map((child) => child.seedUrl),
  };
}

/**
 * 見本の記事を1つ取得し、タイトル・本文・日付・PDF のリンクを取り出す。
 *
 * @returns 取得に失敗、またはタイトルを取れないときは `outcome` が `error`。記事 URL 自体が PDF なら `pdf`
 */
async function observeArticle({
  target,
  site,
  context,
  crawlDate,
}: ArticleRequest): Promise<ArticleObservation> {
  const base: ArticleObservation = {
    url: target.item.url,
    seedUrl: target.seedUrl,
    listTitleNorm: target.item.listTitleNorm,
    listSiteDate: target.item.siteDate,
    outcome: "html",
    status: null,
    error: null,
    title: null,
    titleFromSelector: false,
    bodyChars: 0,
    bodyHasTitle: false,
    siteDate: null,
    pdfLinks: 0,
    loginForm: false,
  };

  try {
    const fetched = await fetchPage(context, target.item.url, "detail");

    if (fetched.kind === "skipped") {
      return { ...base, outcome: "skipped", status: fetched.status };
    }
    // 記事 URL 自体が PDF：クローラはページの本文を空にし、タイトルに一覧のタイトルを使う（5章）
    if (fetched.kind === "pdf") {
      return { ...base, outcome: "pdf" };
    }
    if (fetched.kind !== "html") {
      return {
        ...base,
        outcome: "error",
        error: `記事ページとして読めません（取得した内容: ${fetched.kind}）`,
      };
    }

    const page = fetched.page;
    const pdfLinks = page.querySelectorAll(
      site.detail.pdfLinks ?? CRAWL_SITE_DEFAULTS.detailPdfLinks,
    ).length;
    const loginForm = hasLoginForm(page);
    const article = extractArticle({ page, pageUrl: target.item.url, site, crawlDate });
    return {
      ...base,
      title: article.title,
      titleFromSelector: article.titleFromSelector,
      bodyChars: article.body.length,
      bodyHasTitle: startsWithTitle(article),
      siteDate: article.siteDate,
      pdfLinks,
      loginForm,
    };
  } catch (error) {
    return { ...base, outcome: "error", error: errorMessage(error) };
  }
}

/**
 * 行そのものを記事にした見本の観測（取得しない）。本文は行の文字列なので、先頭にタイトルが入るのは前提とし、指摘の材料にしない。
 */
function rowArticleObservation(
  item: ListItem,
  article: RowArticle,
  seedUrl: string,
): ArticleObservation {
  return {
    url: item.url,
    seedUrl,
    listTitleNorm: item.listTitleNorm,
    listSiteDate: item.siteDate,
    outcome: "row",
    status: null,
    error: null,
    title: article.title,
    titleFromSelector: true,
    bodyChars: article.body.length,
    bodyHasTitle: false,
    siteDate: null,
    pdfLinks: 0,
    loginForm: false,
  };
}

/** 本文の先頭に、タイトルと同じ文字列が入っているか（空白の違いは無視する）。本文の入れ物が見出しを含むと、こうなる。 */
function startsWithTitle({ title, body }: { title: string; body: string }): boolean {
  const compactTitle = title.replace(/\s+/g, "");
  const head = body.replace(/\s+/g, "").slice(0, compactTitle.length + TITLE_SEARCH_CHARS);
  return compactTitle !== "" && head.includes(compactTitle);
}

/** 本文の先頭の何文字までに、タイトルが入っていれば「先頭にある」とみなすか（日付の行やパンくずが前に入る分）。 */
const TITLE_SEARCH_CHARS = 200;

/** パスワードの入力欄があれば、ログインを求めるページとみなす。 */
function hasLoginForm(page: Document): boolean {
  return page.querySelector('input[type="password"]') !== null;
}

/** ページが案内しているフィード（`<link rel="alternate">` の RSS / Atom）の URL。 */
function findFeedLinks(page: Document, pageUrl: string): string[] {
  const links = page.querySelectorAll(
    'link[rel~="alternate"][type="application/rss+xml"], link[rel~="alternate"][type="application/atom+xml"]',
  );
  const urls = [...links].map((link) =>
    resolveHttpUrl(link.getAttribute("href"), page.baseURI || pageUrl),
  );
  return [...new Set(urls.filter((url) => url !== null))];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type ObserveOptions = {
  /** seed ごとに読む見本の記事の数 */
  samplesPerSeed: number;
  /** 追加で確かめるフィードの URL */
  feedUrls: string[];
  /** フィードと比べるために追加で読む一覧ページの URL */
  listUrls: string[];
};

export type ObserveRequest = {
  site: CrawlSite;
  context: Pages;
  /** クロール日（JST の `YYYY-MM-DD`）。seed の URL の展開と、日付の解析に使う */
  crawlDate: string;
  options: ObserveOptions;
};

/** 記事として採らなかった行の内訳。 */
export type DroppedLinks = {
  noLink: number;
  patternMismatch: number;
  duplicate: number;
};

/** 一覧（フィードまたは一覧ページ）1つの観測。 */
export type ListObservation = {
  /** 取得定義に書く URL（日付の展開前） */
  seedUrl: string;
  /** 実際に取得した URL（日付の展開後） */
  fetchedUrl: string;
  format: SeedFormat;
  outcome: "ok" | "skipped" | "error";
  /** `skipped` のときの HTTP ステータス */
  status: number | null;
  error: string | null;
  /** 一覧ページの行の数。フィードは null */
  rows: number | null;
  dropped: DroppedLinks | null;
  items: ListItem[];
  nextPageUrl: string | null;
  loginForm: boolean;
  feedLinks: string[];
  /** 入口のページ（`list.childLists`）のとき、辿った子の一覧ページの URL。入口のページでなければない */
  childListUrls?: string[];
};

/** 見本の記事1つの観測。 */
export type ArticleObservation = {
  url: string;
  seedUrl: string;
  listTitleNorm: string;
  listSiteDate: string | null;
  /** `row` は行そのものを記事にした見本（記事ページを取得していない） */
  outcome: "html" | "pdf" | "row" | "skipped" | "error";
  status: number | null;
  error: string | null;
  title: string | null;
  /** タイトルを `detail.title` のセレクタで取れたか。false なら、og:title か `<title>` から取っている */
  titleFromSelector: boolean;
  bodyChars: number;
  /** 本文の先頭に、タイトルと同じ文字列が入っているか */
  bodyHasTitle: boolean;
  /** 記事ページから読み取った日付（`detail.date`） */
  siteDate: string | null;
  pdfLinks: number;
  loginForm: boolean;
};

export type SiteObservation = {
  seeds: ListObservation[];
  feedCandidates: ListObservation[];
  extraLists: ListObservation[];
  articles: ArticleObservation[];
};

type ListTarget = { url: string; format: SeedFormat };
type ArticleTarget = { item: ListItem; seedUrl: string };
type ListRequest = Omit<ObserveRequest, "options"> & {
  target: ListTarget;
  /** 入口のページから辿った子のページのとき、入口の seed の URL */
  parentSeedUrl?: string;
};
type ArticleRequest = Omit<ObserveRequest, "options"> & { target: ArticleTarget };
