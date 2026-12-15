// 一覧と比べる同じ origin の別ページを選ぶ。保存済みの記事や正解は使わない。
// 2ページ目は同じ枠に別の記事が並ぶので、共通メニューだけが一致しやすい。
// トップは新着欄に同じ記事が載ることがあるので、2ページ目がないときの代わりにする。
import { urlKey } from "../shared/url-key.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { inferNextPage } from "./pagination.ts";

const asset = /\.(?:pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp[34]|css|js)$/i;

export function nextPageUrl(page: Document, selector = inferNextPage(page)) {
  if (!selector) return;
  try {
    const link = page.querySelector(selector);
    return resolveHttpUrl(link?.getAttribute("href") ?? null, page.baseURI) ?? undefined;
  } catch {
    return;
  }
}

export function referenceUrls(page: Document) {
  const here = urlKey(page.URL);
  const origin = new URL(page.URL).origin;
  const urls: { url: string; kind: "next" | "top" | "menu" }[] = [];
  const add = (url: string | undefined, kind: "next" | "top" | "menu") => {
    if (!url) return;
    const parsed = new URL(url);
    parsed.hash = "";
    if (parsed.origin !== origin || urlKey(parsed.href) === here || asset.test(parsed.pathname))
      return;
    if (urls.some((u) => urlKey(u.url) === urlKey(parsed.href))) return;
    urls.push({ url: parsed.href, kind });
  };
  add(nextPageUrl(page), "next");
  add(origin + "/", "top");
  if (!urls.some((u) => u.kind === "top")) {
    // seed がトップのときは、ヘッダ・ナビの最初の同一 origin リンクを使う。
    for (const link of page.querySelectorAll("header a[href],nav a[href],[role=navigation] a[href]")) {
      const before = urls.length;
      add(resolveHttpUrl(link.getAttribute("href"), page.baseURI) ?? undefined, "menu");
      if (urls.length > before) break;
    }
  }
  return urls;
}
