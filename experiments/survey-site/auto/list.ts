import type { CrawlList } from "../shared/crawl-site.ts";
import { parseSiteDate } from "../shared/parse-site-date.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { selectors, textOf } from "./dom.ts";
import { navigation, probeList } from "./list-probe.ts";

// 反復する行を探す。保存済み記事へのリンクと日付を根拠にナビゲーションを区別する。
export function inferList(page: Document, savedUrls: Set<string>, date: string): CrawlList {
  const choices = new Map<
    string,
    { count: number; dated: number; saved: number; urls: Set<string>; list: CrawlList }
  >();
  for (const link of page.querySelectorAll("a[href]")) {
    if (link.closest(navigation) || !textOf(link)) continue;
    const url = resolveHttpUrl(link.getAttribute("href"), page.baseURI);
    if (!url || url === page.URL) continue;
    const row = link.closest("li,tr,article,dd") ?? link.parentElement;
    const item = row && row.querySelectorAll("a[href]").length === 1 ? row : link;
    const dateNode = [...item.querySelectorAll("time,.date,[datetime],span,td")].find((el) =>
      parseSiteDate(el.getAttribute("datetime") ?? textOf(el), date),
    );
    const dateSelector =
      dateNode && selectors(dateNode).find((s) => item.querySelector(s) === dateNode);
    for (const itemSelector of selectors(item)) {
      const list = {
        item: itemSelector,
        articleLink: item === link ? ":scope" : "a[href]",
        date: dateSelector,
      };
      const entry = choices.get(itemSelector) ?? {
        count: 0,
        dated: 0,
        saved: 0,
        urls: new Set<string>(),
        list,
      };
      if (dateSelector) entry.list.date = dateSelector;
      entry.count++;
      entry.dated += Number(!!dateSelector);
      entry.saved += Number(savedUrls.has(url));
      entry.urls.add(url);
      choices.set(itemSelector, entry);
    }
  }
  let best: CrawlList | undefined,
    high = -Infinity;
  for (const { count, dated, saved, urls, list } of choices.values()) {
    if (!saved || !urls.size) continue;
    const matched = page.querySelectorAll(list.item!);
    // 抽出時に同じセレクタがメニューへ広がるのを防ぐ。
    if ([...matched].some((el) => el.closest(navigation))) continue;
    const total = matched.length;
    const score =
      4 * saved +
      (3 * dated) / count +
      Math.log1p(urls.size) -
      (3 * (total - count)) / total -
      list.item!.length * 0.01;
    if (score > high) {
      best = list;
      high = score;
    }
  }
  // メニューが div 等の場合も、同数以上の保存記事を含むなら、単一の反復ブロックに絞る。
  const { list: scoped, nextPage } = probeList(page, date);
  function savedMatches(list: CrawlList) {
    const hits = new Set<string>();
    for (const row of page.querySelectorAll(list.item!)) {
      const a = list.articleLink === ":scope" ? row : row.querySelector(list.articleLink!);
      const url = resolveHttpUrl(a?.getAttribute("href") ?? null, page.baseURI);
      if (url && savedUrls.has(url)) hits.add(url);
    }
    return hits.size;
  }
  if (scoped && savedMatches(scoped) >= Math.max(1, best ? savedMatches(best) : 0)) return scoped;
  if (!best) throw Error("保存済み記事へのリンクを一覧から特定できません");
  return nextPage ? { ...best, nextPage } : best;
}
