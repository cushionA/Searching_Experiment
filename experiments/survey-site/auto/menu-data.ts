import { textOf } from "./dom.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { extractListItems } from "../src/selectors.ts";
import type { CrawlSite, CrawlList } from "../shared/crawl-site.ts";

export function getMenu(page: Document) {
  const blocks = [...page.querySelectorAll("header,nav,[role=navigation]")];
  // 最大のメニューを選ぶ。ヘッダーとその中の nav は重複させない。
  const menus = blocks.map((block) => {
    const links = new Map<string, string>();
    for (const a of block.querySelectorAll("a[href]")) {
      const url = resolveHttpUrl(a.getAttribute("href"), page.baseURI);
      if (url && textOf(a) && url.split("#")[0] !== page.URL.split("#")[0])
        links.set(url, textOf(a));
    }
    return { labels: [...links.values()], urls: [...links.keys()], html: block.outerHTML };
  });
  return menus
    .filter((m) => m.labels.length >= 5)
    .sort((a, b) => b.labels.length - a.labels.length)[0];
}

export function evaluateList(
  page: Document,
  crawlDate: string,
  gold: Set<string>,
  { list, reason }: { list: CrawlList | null; reason: string | null },
) {
  const pageUrl = page.URL;
  if (!list) return { outcome: "hold", reason };
  const site: CrawlSite = {
    code: "C-001",
    name: "fixture",
    url: pageUrl,
    publisherOrder: 1,
    isEnabled: true,
    browser: "axios",
    proxy: "none",
    seeds: [{ url: pageUrl, format: "html" }],
    list,
    detail: { title: "h1" },
  };
  const { items } = extractListItems({ page, pageUrl, site, crawlDate });
  const exact =
    gold.size > 0 && items.length === gold.size && items.every((item) => gold.has(item.url));
  return { outcome: exact ? "exact" : "wrong", selector: list.item };
}
