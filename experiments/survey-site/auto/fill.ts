// ブランク（seed とサイト名だけの result.json）を、LLM を使わずに埋める。
// 一覧は seed と同じ origin の別ページ（2ページ目・トップ）との差分で選び、記事は選んだ一覧の行から読む。
// 保存済みの記事 URL を一覧の正解として使わない（取得記録は記事を読むときだけ使う）。
import type { CrawlList, CrawlSite } from "../shared/crawl-site.ts";
import { urlKey } from "../shared/url-key.ts";
import { extractFeedItems, looksLikeFeed } from "../src/feed.ts";
import { expandSeedUrl, type Pages } from "../src/pages.ts";
import { extractRows } from "../src/selectors.ts";
import { DetailInferenceError, learnDetail } from "./detail.ts";
import { documentOf, type Sample } from "./dom.ts";
import { readFileSync } from "node:fs";
import { inferListMetadata } from "./list-metadata.ts";
import { probeList } from "./list-probe.ts";
import { listCandidates, scoreCandidates, type Reference, type Weights } from "./list-rank.ts";
import { inferNextPage } from "./pagination.ts";
import { referenceUrls } from "./reference.ts";

export type ListMode = "plain" | "diff" | "learned";
type ListWeights = Weights & { threshold?: number; confident?: number };
export type FillOptions = { listMode?: ListMode; limit?: number; threshold?: number; weights?: ListWeights };
// 学習済みの重み（bench/train-list.ts の出力）。開発用の分割だけで学習した。
export const LIST_WEIGHTS: ListWeights = JSON.parse(
  readFileSync(new URL("./list-weights.json", import.meta.url), "utf8"),
);
export type Abort =
  | "ACCESS_DENIED"
  | "NOT_FOUND"
  | "FETCH_FAILED"
  | "SEED_NOT_LIST"
  | "SELECTOR_NOT_FOUND"
  | "NEEDS_BROWSER";
type Probe = ReturnType<typeof probeList>;

export function toToolSeed(url: string) {
  return url.replace(/%%YYYY/g, "{yyyy}").replace(/%%MM/g, "{mm}").replace(/%%DD/g, "{dd}");
}

// 記事リンクがほとんどなく、スクリプトだけが大きいページは描画が要る。
export function looksScriptRendered(page: Document) {
  const links = page.querySelectorAll("body a[href]").length;
  const text = (page.body?.textContent ?? "").replace(/\s+/g, "").length;
  const scripts = [...page.querySelectorAll("script")].reduce(
    (n, s) => n + (s.textContent?.length ?? 0),
    0,
  );
  return links < 15 && text < 800 && (scripts > 2000 || page.querySelector("#app,#root,#__next,#__nuxt"));
}

// 候補を列挙し、比較ページとの差分を含む特徴量で順位を付ける。確率がしきい値未満なら保留する。
export function chooseLearned(
  page: Document,
  refs: Reference[],
  crawlDate: string,
  weights: Weights,
  threshold: number,
) {
  const ranked = scoreCandidates(listCandidates(page, crawlDate, refs), weights);
  const candidates = ranked.slice(0, 5).map((c) => ({
    list: c.list,
    kind: c.kind,
    probability: +c.probability.toFixed(3),
    count: c.urls.length,
    urls: c.urls.slice(0, 3),
  }));
  const top = ranked[0];
  if (!top) return { list: null, reason: "反復する記事リンクの候補なし", candidates, probability: 0 };
  if (top.probability < threshold)
    return { list: null, reason: "一覧候補の確率がしきい値未満", candidates, probability: top.probability };
  let list = { ...top.list };
  try {
    list = inferListMetadata(page, list, crawlDate);
  } catch {
    // 題名・日付を補えなくても一覧の URL は変えない
  }
  const nextPage = inferNextPage(page);
  if (nextPage) list.nextPage = nextPage;
  return { list, reason: null, candidates, probability: top.probability };
}

export function chooseList(page: Document, refs: Document[], crawlDate: string, mode: ListMode) {
  const attempts: { reference: string | null; probe: Probe }[] = [];
  const run = (ref?: Document) => {
    try {
      const probe = probeList(page, crawlDate, "distinct", ref);
      attempts.push({ reference: ref?.URL ?? null, probe });
      return probe;
    } catch {
      return undefined;
    }
  };
  if (mode === "diff") {
    for (const ref of refs) {
      const probe = run(ref);
      if (probe?.list) return { probe, attempts };
    }
  }
  const probe = run();
  return { probe, attempts };
}

export async function fillSite({
  code,
  seed,
  name,
  pages,
  staticSeedHtml,
  options = {},
}: {
  code: string;
  seed: string;
  name?: string;
  pages: Pages;
  staticSeedHtml?: string;
  options?: FillOptions;
}) {
  const {
    listMode = "learned",
    limit = 5,
    weights = LIST_WEIGHTS,
    threshold = weights.threshold ?? 0.5,
  } = options;
  const { crawlDate } = pages;
  const seedUrl = expandSeedUrl(toToolSeed(seed), crawlDate);
  const review: string[] = [];
  const abort = (category: Abort, reason: string, extra: object = {}) =>
    ({ status: "aborted", category, reason, review, ...extra }) as const;
  let seedPage: Awaited<ReturnType<Pages["get"]>>;
  try {
    seedPage = await pages.get(seedUrl);
  } catch (error) {
    return abort("FETCH_FAILED", String(error));
  }
  if ([401, 403].includes(seedPage.status)) return abort("ACCESS_DENIED", `HTTP ${seedPage.status}`);
  if ([404, 410].includes(seedPage.status)) return abort("NOT_FOUND", `HTTP ${seedPage.status}`);
  if (seedPage.status !== 200) return abort("FETCH_FAILED", `HTTP ${seedPage.status}`);
  if (seedPage.pdf || !seedPage.text) return abort("SEED_NOT_LIST", "seed が PDF または空");
  const url = new URL(seedPage.url);
  const rss = looksLikeFeed(seedPage.text);
  const site: CrawlSite = {
    code,
    name: name || url.hostname,
    url: url.origin + "/",
    publisherOrder: 1,
    isEnabled: true,
    browser: "axios",
    proxy: "internal",
    seeds: [{ url: toToolSeed(seed), format: rss ? "rss" : "html" }],
    detail: { title: "h1" },
  };
  let itemUrls: string[];
  let listInfo: Record<string, unknown> = {};
  if (rss) {
    itemUrls = extractFeedItems({ xml: seedPage.text, feedUrl: url.href, site, crawlDate }).map(
      (i) => i.url,
    );
  } else {
    const page = documentOf({ url: url.href, html: seedPage.text });
    const references: Reference[] = [];
    for (const ref of referenceUrls(page)) {
      try {
        const saved = await pages.get(ref.url);
        if (saved.status !== 200 || saved.pdf || !saved.text) continue;
        const doc = documentOf({ url: saved.url, html: saved.text });
        if (new URL(doc.URL).origin === url.origin && urlKey(doc.URL) !== urlKey(page.URL))
          references.push({ doc, kind: ref.kind });
      } catch {
        // オフラインで比較ページが未保存
      }
    }
    const refs = references.map((r) => r.doc);
    let probe: { list: CrawlList | null; reason: string | null } | undefined;
    if (listMode === "learned") {
      const learned = chooseLearned(page, references, crawlDate, weights, threshold);
      probe = learned;
      const confident = weights.confident ?? 0.7;
      if (learned.list && learned.probability < confident)
        review.push(
          `一覧の確率 ${learned.probability.toFixed(2)} が ${confident} 未満: fill.json の list.candidates の他候補と見比べる`,
        );
      listInfo = {
        references: references.map((r) => ({ url: r.doc.URL, kind: r.kind })),
        probability: learned.probability,
        threshold,
        candidates: learned.candidates,
      };
    } else {
      const chosen = chooseList(page, refs, crawlDate, listMode);
      probe = chosen.probe;
      listInfo = {
        references: refs.map((r) => r.URL),
        attempts: chosen.attempts.map(({ reference, probe }) => ({
          reference,
          reason: probe.reason,
          list: probe.list,
          candidates: probe.candidates.map(({ urls, ...c }) => ({ ...c, urls: urls.slice(0, 3) })),
        })),
      };
    }
    if (!probe?.list) {
      const category = looksScriptRendered(page) ? "NEEDS_BROWSER" : "SELECTOR_NOT_FOUND";
      for (const doc of [page, ...refs]) doc.defaultView?.close();
      return abort(category, probe?.reason ?? "一覧を推定できない", { list: listInfo });
    }
    site.list = probe.list;
    itemUrls = extractRows(page, probe.list, crawlDate, url.href).items.map((i) => i.url);
    // 描画前の seed でも同じ一覧が読めるかで、取得方式を決める。
    if (staticSeedHtml !== undefined) {
      const raw = documentOf({ url: url.href, html: staticSeedHtml });
      let count = 0;
      try {
        count = extractRows(raw, probe.list, crawlDate, url.href).items.length;
      } catch {
        count = 0;
      }
      listInfo.staticItems = count;
      if (count < itemUrls.length * 0.5) site.browser = "playwright";
      raw.defaultView?.close();
    }
    for (const doc of [page, ...refs]) doc.defaultView?.close();
  }
  listInfo.items = itemUrls.length;

  const samples: Sample[] = [];
  const missing: string[] = [];
  const used = new Set<string>();
  for (const itemUrl of itemUrls) {
    const article = new URL(itemUrl);
    article.hash = "";
    if (urlKey(article.href) === urlKey(url.href) || used.has(article.href)) continue;
    used.add(article.href);
    try {
      const saved = await pages.get(article.href);
      if (saved.pdf || saved.status !== 200 || !saved.text) continue;
      if (new URL(saved.url).origin !== new URL(samples[0]?.url ?? saved.url).origin) continue;
      samples.push({ url: saved.url, html: saved.text });
    } catch {
      missing.push(article.href);
    }
    if (samples.length === limit) break;
  }
  let method: string | undefined;
  if (samples.length) {
    try {
      const learned = learnDetail(samples);
      site.detail = learned.template.detail;
      method = learned.method;
      review.push(...learned.review);
    } catch (error) {
      if (!(error instanceof DetailInferenceError) && !(error instanceof Error)) throw error;
      review.push("記事ページの定義を推定できない: " + (error as Error).message);
    }
  } else review.push("一覧から読める記事の HTML がない");
  return {
    status: samples.length && method ? "done" : "partial",
    site,
    review,
    method,
    list: listInfo,
    samples: samples.map((s) => s.url),
    missingSamples: missing.length,
  } as const;
}

export type FillResult = Awaited<ReturnType<typeof fillSite>>;
export type { CrawlList };
