import { parseSiteDate } from "../../shared/parse-site-date.ts";
import { listDedupeKey } from "../../src/items.ts";
import { extractRows, readUrl } from "../../src/selectors.ts";
import { compact, grams, overlap, textOf } from "../dom.ts";
import { jaccard, paths, type Candidate } from "./regions.ts";

export type Article = { url: string; page: Document };

function trigrams(value: string) {
  const text = compact(value).replace(/[\p{P}\p{S}]/gu, "");
  const set = new Set<string>();
  for (let i = 0; i + 3 <= text.length; i++) set.add(text.slice(i, i + 3));
  return set;
}

function titleMatch(label: string, titles: string[]) {
  const a = trigrams(label);
  if (!a.size) return;
  let best = 0;
  for (const title of titles) {
    const b = trigrams(title);
    if (!b.size) continue;
    const common = [...a].filter((s) => b.has(s)).length;
    best = Math.max(best, common / Math.min(a.size, b.size));
  }
  return best;
}

function signals({ page, url }: Article, crawlDate: string) {
  const body = page.querySelector("article") ?? page.querySelector("main,[role=main]") ?? page.body;
  const titles = [
    page.title,
    page.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "",
    ...[...page.querySelectorAll('h1,h2,[itemprop="headline"]')].slice(0, 5).map(textOf),
  ].filter(Boolean);
  const when =
    page
      .querySelector('meta[property="article:published_time"],meta[itemprop="datePublished"]')
      ?.getAttribute("content") ??
    body.querySelector("time")?.getAttribute("datetime") ??
    body.querySelector("time")?.textContent;
  return {
    url,
    final: page.URL,
    titles,
    date: parseSiteDate(when ?? "", crawlDate),
    paths: paths(body, 5),
    text: grams(textOf(body)),
  };
}

// 一覧CSSがリンクだけの場合も、同じ行で一意な time は照合に使える。
function rowDates(page: Document, crawlDate: string) {
  const result = new Map<string, string>();
  for (const el of page.querySelectorAll("time")) {
    const row = el.closest("li,tr,article,dd,[role=listitem]") ?? el.parentElement;
    if (!row || row.querySelectorAll("time").length !== 1) continue;
    const date = parseSiteDate(el.getAttribute("datetime") || textOf(el), crawlDate);
    if (!date) continue;
    for (const a of row.querySelectorAll("a[href]")) {
      const href = readUrl(a, "href", page.baseURI);
      if (href) result.set(href, date);
    }
  }
  return result;
}

const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : undefined);

// 指定された2件の保存記事だけを照合。未保存の記事を失敗扱いしない。
export function crosscheck(
  page: Document,
  crawlDate: string,
  options: Candidate[],
  articles: Article[],
) {
  if (articles.length !== 2) throw Error("記事は2件必要です");
  const fallback = rowDates(page, crawlDate);
  const pair = articles.map((a) => signals(a, crawlDate));
  const structure = jaccard(pair[0].paths, pair[1].paths);
  const variation = 1 - overlap(pair[0].text, pair[1].text).f1;
  return options
    .slice(0, 5)
    .map((option) => {
      const { list } = option;
      const { items } = extractRows(page, list, crawlDate);
      const titles: number[] = [],
        dates: number[] = [];
      const matches = new Set<string>();
      for (const sample of pair) {
        const keys = [sample.url, sample.final].map((u) => listDedupeKey(u, list));
        const item = items.find((i) => keys.includes(i.urlKey));
        if (!item || matches.has(item.urlKey)) continue;
        matches.add(item.urlKey);
        const title = titleMatch(item.listTitleNorm, sample.titles);
        if (title !== undefined && sample.titles.length) titles.push(title);
        const date = item.siteDate ?? fallback.get(item.url);
        if (date && sample.date) dates.push(+(date === sample.date));
      }
      const title = mean(titles),
        date = mean(dates);
      // 日付が双方にない場合は加点しない。構造と可変性は両方のリンクを含む場合だけ。
      const bonus =
        (title ?? 0) * matches.size +
        (date ?? 0) * 0.5 +
        (matches.size === 2 && title && title >= 0.5 ? (structure + variation) * 0.5 : 0);
      return {
        option,
        score: option.rule + bonus,
        sampleMatches: matches.size,
        evidence: {
          title,
          date,
          structure: matches.size === 2 ? structure : undefined,
          variation: matches.size === 2 ? variation : undefined,
        },
      };
    })
    .sort((a, b) => b.score - a.score);
}
