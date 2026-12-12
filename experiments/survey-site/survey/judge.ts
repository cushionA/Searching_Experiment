// 調査の判定：観測（observe.ts）から、取得定義の問題点（指摘）と総合の結果を決める。通信はしない
// - 指摘は `check`（検査の名前）で識別する。調査スキルは、この名前を見て次の手を決める
// - 重さ：`ng` = この定義のままではクローラが取れない・取りこぼす / `warn` = 取れるが確かめたほうがよい / `info` = 定義を決める材料
// - しきい値は、設計書 03 の値（本文 200 文字、タイトル 500 文字）に合わせる
import { type CrawlSite, siteForSeed } from "../shared/crawl-site.ts";
import { INFRA_CONFIG } from "../src/config.ts";
import type { ArticleObservation, ListObservation, SiteObservation } from "./observe.ts";

/**
 * 観測から、指摘の一覧と総合の結果を決める。
 *
 * @returns `verdict` は、`ng` の指摘が1つでもあれば `ng`、なければ `warn` の有無で `warn` か `ok`
 */
export function judgeSite({ site, observation }: JudgeInput): Judgement {
  const feedComparisons = compareFeeds(site, observation);
  const findings = [
    ...observation.seeds.flatMap((seed) => judgeList(seed, site)),
    ...judgeFeedComparisons({ site, observation, feedComparisons }),
    ...judgeSamples(observation),
    ...observation.articles.flatMap(judgeArticle),
  ];

  const levels = new Set(findings.map((finding) => finding.level));
  const verdict = levels.has("ng") ? "ng" : levels.has("warn") ? "warn" : "ok";
  return { verdict, findings, feedComparisons };
}

/** seed 1つ分の指摘（取得できたか、記事を見つけたか、日付・並び順・タイトル・ページ送り）。 */
function judgeList(seed: ListObservation, site: CrawlSite): Finding[] {
  const target = seed.seedUrl;
  const list = siteForSeed(site, seed.seedUrl).list;

  // 取得できなかった seed は、ほかの検査ができないので、ここで終える
  if (seed.outcome === "error") {
    return [{ check: "seed_fetch_failed", level: "ng", target, message: seed.error ?? "" }];
  }
  if (seed.outcome === "skipped") {
    const check =
      seed.status === 401 || seed.status === 403 ? "seed_access_denied" : "seed_not_found";
    return [{ check, level: "ng", target, message: `HTTP ${seed.status}` }];
  }
  if (seed.loginForm) {
    return [
      { check: "login_required", level: "ng", target, message: "パスワードの入力欄があります" },
    ];
  }
  if (seed.items.length === 0) {
    const detail =
      seed.rows === null ? "フィードに対象の項目がありません" : `行 ${seed.rows} 件、記事 0 件`;
    return [{ check: "list_no_items", level: "ng", target, message: detail }];
  }

  const findings: Finding[] = [];

  // URL のパターンで落ちた行が、採った記事より多い
  const excluded = seed.dropped?.patternMismatch ?? 0;
  if (excluded > seed.items.length) {
    findings.push({
      check: "list_links_dropped",
      level: "warn",
      target,
      message: `パターンに合わない ${seed.dropped?.patternMismatch} 件、採った記事 ${seed.items.length} 件`,
    });
  }

  // 日付：フィードか、list.date・list.dateBefore を書いた一覧ページなら、すべて解析できるはず
  const expectsDate =
    seed.format === "rss" || list?.date !== undefined || list?.dateBefore !== undefined;
  const dated = seed.items.filter((item) => item.siteDate !== null).length;
  if (expectsDate && dated < seed.items.length) {
    findings.push({
      check: "list_date_unparsed",
      level: dated === 0 ? "ng" : "warn",
      target,
      message: `${seed.items.length} 件のうち ${dated} 件だけ日付を解析できました`,
    });
  }

  // 並び順：「ページ内がすべて取得済みなら止める」は、新しい順に並んでいることが前提
  if (!isNewestFirst(seed.items.map((item) => item.siteDate))) {
    findings.push({
      check: "list_not_newest_first",
      level: "warn",
      target,
      message: "日付が新しい順に並んでいません",
    });
  }

  // タイトル：新着は URL とタイトルの組で判定するので、空や、日によって変わる文字があると困る
  const emptyTitles = seed.items.filter((item) => item.listTitleNorm === "").length;
  if (emptyTitles > 0) {
    findings.push({
      check: "list_title_empty",
      level: "warn",
      target,
      message: `${emptyTitles} 件のタイトルが空です`,
    });
  }
  const volatile = seed.items.filter((item) => VOLATILE_TITLE.test(item.listTitleNorm));
  if (volatile.length > 0) {
    findings.push({
      check: "list_title_volatile",
      level: "warn",
      target,
      message: `新着の印らしい文字を含むタイトルが ${volatile.length} 件あります（例: ${volatile[0]?.listTitleNorm}）`,
    });
  }

  // ページ送り：セレクタを書いたのに、1ページ目で次のページが見つからない
  if (seed.format === "html" && list?.nextPage !== undefined && seed.nextPageUrl === null) {
    findings.push({
      check: "list_next_page_not_found",
      level: "warn",
      target,
      message: `list.nextPage（${list.nextPage}）に合うリンクがありません`,
    });
  }

  return findings;
}

/**
 * フィードと一覧ページを突き合わせる。フィードごとに、取得できた一覧ページのすべてと比べる。
 * 「欠け」は、一覧ページにあってフィードにない記事のうち、フィードにもある記事より上（新しい側）に並んでいるもの。
 * フィードが新しい N 件しか持たないことによる、古い側の不足は欠けに数えない。
 */
function compareFeeds(site: CrawlSite, observation: SiteObservation): FeedComparison[] {
  const all = [...observation.seeds, ...observation.feedCandidates, ...observation.extraLists];
  const readable = all.filter((list) => list.outcome === "ok" && list.items.length > 0);
  const feeds = readable.filter((list) => list.format === "rss");
  const lists = readable.filter((list) => list.format === "html");
  const seedUrls = new Set(site.seeds.map((seed) => seed.url));

  return feeds.flatMap((feed) =>
    lists.map((list) => {
      const inFeed = new Set(feed.items.map((item) => item.urlKey));
      const matched = list.items.map((item) => inFeed.has(item.urlKey));
      const lastMatched = matched.lastIndexOf(true);
      return {
        feedUrl: feed.seedUrl,
        feedIsSeed: seedUrls.has(feed.seedUrl),
        listUrl: list.seedUrl,
        feedItems: feed.items.length,
        listItems: list.items.length,
        overlap: matched.filter(Boolean).length,
        gaps: list.items
          .filter((_, index) => !matched[index] && index < lastMatched)
          .map((item) => item.url),
      };
    }),
  );
}

/**
 * フィードの突き合わせの指摘。フィードごとに、重なりが最も多い一覧ページとの結果で決める
 * （seed が分野ごとに分かれているサイトでは、別の分野の一覧と比べても意味がないため）。
 */
function judgeFeedComparisons({ site, observation, feedComparisons }: FeedJudgeInput): Finding[] {
  const findings: Finding[] = [];

  // rss の seed があるのに、比べる一覧ページがない
  const rssSeeds = observation.seeds.filter(
    (seed) => seed.format === "rss" && seed.outcome === "ok",
  );
  for (const seed of rssSeeds) {
    if (!feedComparisons.some((comparison) => comparison.feedUrl === seed.seedUrl)) {
      findings.push({
        check: "feed_not_compared",
        level: "warn",
        target: seed.seedUrl,
        message: "比べる一覧ページがなく、フィードに欠けがないかを確かめられていません",
      });
    }
  }

  const feedUrls = new Set(feedComparisons.map((comparison) => comparison.feedUrl));
  for (const feedUrl of feedUrls) {
    const best = feedComparisons
      .filter((comparison) => comparison.feedUrl === feedUrl)
      .reduce((a, b) => (b.overlap > a.overlap ? b : a));
    const compared = `一覧 ${best.listUrl}（${best.listItems} 件）、フィード ${best.feedItems} 件、共通 ${best.overlap} 件`;

    // 重なりがない：同じ記事の一覧ではないか、URL の形が違う
    if (best.overlap === 0) {
      findings.push({
        check: "feed_no_overlap",
        level: "warn",
        target: feedUrl,
        message: compared,
      });
      continue;
    }

    // 欠けがある：seed にしているフィードなら取りこぼす。候補のフィードなら、rss にしない材料
    if (best.gaps.length > 0) {
      findings.push({
        check: "feed_missing_articles",
        level: best.feedIsSeed ? "ng" : "info",
        target: feedUrl,
        message: `一覧にあってフィードにない記事が ${best.gaps.length} 件あります（${compared}）`,
      });
      continue;
    }

    // 欠けがない候補のフィード：seed を rss にできる
    if (!best.feedIsSeed) {
      findings.push({ check: "feed_available", level: "info", target: feedUrl, message: compared });
    }
  }

  // 一覧ページを読むセレクタがないので、指定された一覧ページを読めなかった
  if (site.list?.articleLink === undefined && rssSeeds.length > 0) {
    findings.push({
      check: "list_selector_missing",
      level: "info",
      target: site.code,
      message: "list.articleLink がないので、フィードと一覧ページを比べられません",
    });
  }

  return findings;
}

/**
 * 見本の記事を1件も読めていなければ、記事ページのセレクタを確かめられていない。
 * ただし、見本がすべて記事 URL 自体が PDF のサイトは、確かめる記事ページがないので指摘しない（PDF の指摘は `article_is_pdf`）。
 */
function judgeSamples(observation: SiteObservation): Finding[] {
  const hasItems = observation.seeds.some((seed) => seed.items.length > 0);
  const hasHtmlArticle = observation.articles.some(
    (article) => article.outcome === "html" || article.outcome === "row",
  );
  const allPdf =
    observation.articles.length > 0 &&
    observation.articles.every((article) => article.outcome === "pdf");
  if (!hasItems || hasHtmlArticle || allPdf) {
    return [];
  }
  return [
    {
      check: "no_article_verified",
      level: "ng",
      target: "articles",
      message: "記事ページを1件も読めておらず、detail のセレクタを確かめられていません",
    },
  ];
}

/** 見本の記事1つ分の指摘（取得できたか、タイトル・本文・日付）。 */
function judgeArticle(article: ArticleObservation): Finding[] {
  const target = article.url;

  // 取得できなかった・タイトルを取れなかった記事は、ほかの検査ができないので、ここで終える
  if (article.outcome === "error") {
    return [{ check: "article_failed", level: "ng", target, message: article.error ?? "" }];
  }
  if (article.outcome === "skipped") {
    return [
      { check: "article_http_error", level: "warn", target, message: `HTTP ${article.status}` },
    ];
  }
  // 記事 URL 自体が PDF：本文は PDF から取る（5章）。一覧のタイトルが表示用のタイトルになるので、空だと困る
  if (article.outcome === "pdf") {
    const level = article.listTitleNorm === "" ? "ng" : "info";
    const message =
      article.listTitleNorm === ""
        ? "記事 URL 自体が PDF で、タイトルに使う一覧のタイトルが空です"
        : "記事 URL 自体が PDF です";
    return [{ check: "article_is_pdf", level, target, message }];
  }
  if (article.loginForm) {
    return [
      { check: "login_required", level: "ng", target, message: "パスワードの入力欄があります" },
    ];
  }

  const findings: Finding[] = [];
  const fromPage = article.outcome === "html";
  const titleChars = article.title?.length ?? 0;
  if (titleChars > MAX_TITLE_CHARS) {
    findings.push({
      check: "article_title_too_long",
      level: "ng",
      target,
      message: `タイトルが ${titleChars} 文字です（上限 ${MAX_TITLE_CHARS} 文字）`,
    });
  }

  // タイトルがセレクタで取れていない：og:title や <title> はサイト名が付くことが多く、記事名だけにならない
  if (fromPage && article.title !== null && !article.titleFromSelector) {
    findings.push({
      check: "article_title_fallback",
      level: "warn",
      target,
      message: `detail.title に合う要素がなく、og:title か <title> から取っています（${article.title}）`,
    });
  }

  // 本文の先頭にタイトルが入っている：本文の入れ物が見出しまで含んでいる
  if (fromPage && article.bodyHasTitle) {
    findings.push({
      check: "article_body_includes_title",
      level: "warn",
      target,
      message: "本文の先頭にタイトルが入っています（本文の入れ物が見出しを含んでいます）",
    });
  }

  // 本文が短い：クローラはフォールバック抽出に切り替える。PDF のリンクがある記事は、本文が PDF 側にあることが多い
  // 行そのものを記事にした見本は、フォールバック抽出をしないので、短くてもそのまま記事になる
  if (fromPage && article.bodyChars < INFRA_CONFIG.MIN_SELECTOR_BODY_CHARS) {
    findings.push({
      check: "article_body_short",
      level: article.pdfLinks > 0 ? "info" : "warn",
      target,
      message: `セレクタで取れた本文が ${article.bodyChars} 文字です（${INFRA_CONFIG.MIN_SELECTOR_BODY_CHARS} 文字未満。PDF のリンク ${article.pdfLinks} 件）`,
    });
  }

  // 日付：一覧でも記事ページでも取れないと、Closer が取得日で補う（date_fallback_rate に数える）
  if (article.listSiteDate === null && article.siteDate === null) {
    findings.push({
      check: "article_date_missing",
      level: "warn",
      target,
      message: "一覧でも記事ページでも日付を取れません",
    });
  }

  return findings;
}

/** 日付（取れなかったものは除く）が、新しい順に並んでいるか。 */
function isNewestFirst(dates: (string | null)[]): boolean {
  const known = dates.filter((date) => date !== null);
  return known.every((date, index) => index === 0 || date <= (known[index - 1] ?? date));
}

/** 表示用タイトルの上限（設計書 03 の 6.2。超えるレコードは Closer が除く）。 */
const MAX_TITLE_CHARS = 500;

/** 一覧のタイトルに付く、新着の印らしい文字。掲載から日が経つと消えるので、同じ記事が別の組に見える。 */
const VOLATILE_TITLE = /(?:^|[\s[【（(])(?:new|up|新着|更新)(?:$|[\s\]】）)!！])/i;

export type FindingLevel = "ng" | "warn" | "info";

/** 取得定義の問題点、または定義を決める材料。 */
export type Finding = {
  /** 検査の名前。調査スキルが分岐に使う */
  check: string;
  level: FindingLevel;
  /** 対象の URL（サイト全体のことならサイトコードなど） */
  target: string;
  message: string;
};

/** フィードと一覧ページの突き合わせの結果。 */
export type FeedComparison = {
  feedUrl: string;
  /** 取得定義の seed にしているフィードか（候補のフィードなら false） */
  feedIsSeed: boolean;
  listUrl: string;
  feedItems: number;
  listItems: number;
  /** 両方にある記事の数 */
  overlap: number;
  /** 欠け：一覧ページにあってフィードにない記事の URL */
  gaps: string[];
};

export type Judgement = {
  verdict: "ok" | "warn" | "ng";
  findings: Finding[];
  feedComparisons: FeedComparison[];
};

type JudgeInput = { site: CrawlSite; observation: SiteObservation };
type FeedJudgeInput = JudgeInput & { feedComparisons: FeedComparison[] };
