// 回答（result.json）のセレクタを保存ページに当てる。採点と、採点用の記事の選定だけが使う。
import { resolveHttpUrl } from "../src/items.ts";

export type GoldResult = {
  meta: { seed_url: string; rendering?: string; list_rendering?: string; site_name?: string };
  list_page: {
    article_url?: { selector?: string | null };
    next_page_url?: { selector?: string | null };
    pagination_type?: string;
  };
  detail_page: {
    title?: { selector?: string | null };
    content?: Record<string, { selector: string }[]>;
  };
  excluded_selectors?: { selector: string }[];
};

export function safeAll(root: ParentNode, selector: string | null | undefined): Element[] {
  if (!selector) return [];
  try {
    return [...root.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

function excludedOf(page: Document, excluded: string[]) {
  const drop = new Set<Element>();
  for (const css of excluded) for (const el of safeAll(page, css)) drop.add(el);
  return (el: Element) => [...drop].some((d) => d === el || d.contains(el));
}

// 記事リンクのセレクタに合う要素の href。a 以外に合うときは、祖先か子孫の a を使う。
export function linkUrls(page: Document, selector: string, excluded: string[] = []) {
  const isDropped = excludedOf(page, excluded);
  const urls: string[] = [];
  for (const el of safeAll(page, selector)) {
    if (isDropped(el)) continue;
    const link = el.matches("a[href]")
      ? el
      : (el.closest("a[href]") ?? el.querySelector("a[href]"));
    const url = resolveHttpUrl(link?.getAttribute("href") ?? null, page.baseURI);
    if (!url) continue;
    const parsed = new URL(url);
    parsed.hash = "";
    if (!urls.includes(parsed.href)) urls.push(parsed.href);
  }
  return urls;
}

export function selectorValid(page: Document, selector: string) {
  try {
    page.querySelectorAll(selector);
    return true;
  } catch {
    return false;
  }
}

export function goldListUrls(page: Document, gold: GoldResult) {
  const selector = gold.list_page.article_url?.selector;
  if (!selector) return [];
  const excluded = (gold.excluded_selectors ?? []).map((e) => e.selector);
  return linkUrls(page, selector, excluded).filter((u) => u.split("#")[0] !== page.URL.split("#")[0]);
}
