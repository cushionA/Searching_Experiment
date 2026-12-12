import type { CrawlList } from "../shared/crawl-site.ts";
import { normalizeListTitle } from "../shared/normalize-list-title.ts";
import { urlKey } from "../shared/url-key.ts";

export type RowArticle = { title: string; body: string };
export type ListItem = {
  url: string;
  urlKey: string;
  listTitleNorm: string;
  siteDate: string | null;
  article?: RowArticle;
};

export function resolveHttpUrl(value: string | null, base: string): string | null {
  if (!value?.trim() || !URL.canParse(value, base)) return null;
  const url = new URL(value, base);
  return ["http:", "https:"].includes(url.protocol) ? url.href : null;
}

export function listDedupeKey(url: string, list?: CrawlList) {
  return urlKey(url) + (list?.keepFragment ? new URL(url).hash : "");
}

// HTML とフィードで同じ条件を適用し、落ちた件数は実際の抽出時に数える。
export function collectItems(list: CrawlList = {}) {
  const items: ListItem[] = [];
  const seen = new Set<string>();
  const dropped = { noLink: 0, patternMismatch: 0, duplicate: 0 };
  const pattern = list.articleUrlPattern && new RegExp(list.articleUrlPattern);
  function add(url: string | null, title: string, siteDate: string | null, article?: RowArticle) {
    if (!url) return dropped.noLink++;
    if (!article && pattern && !pattern.test(url)) return dropped.patternMismatch++;
    const prefix =
      siteDate && (list.titleWithDate || (article && list.rowAsArticle)) ? siteDate + " " : "";
    const listTitleNorm = normalizeListTitle(prefix + title);
    const key = listDedupeKey(url, list);
    const id = article ? key + "\n" + listTitleNorm : key;
    if (seen.has(id)) return dropped.duplicate++;
    seen.add(id);
    items.push({ url, urlKey: key, listTitleNorm, siteDate, article });
  }
  return { items, dropped, add };
}
