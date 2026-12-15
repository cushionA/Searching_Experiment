import { resolveHttpUrl } from "../src/items.ts";
import { urlKey } from "../shared/url-key.ts";

// ページ番号や href を固定すると2ページ目で同じ URL に戻ってしまう。
const pager = [
  '[class*="pagin" i]',
  '[class*="pager" i]',
  '[class*="pagenav" i]',
  '[class*="page-nav" i]',
  '[class*="page-number" i]',
  '[id*="pager" i]',
  '[aria-label*="pagination" i]',
  '[aria-label*="ページ"]',
].join(",");
const nextLabel =
  /^(?:次(?:へ|のページ(?:へ)?|ページ(?:へ)?|の\d+件(?:へ)?)?|next(?:\s+page)?)[>›»→]*$/i;
const nextClass = /^(?:next|nextpostslink|next-page|page-next|pager-next|pagination-next)$/i;
const relation = 'a[rel~="next" i][href]';
const isNext = (el: Element | null) => el && [...el.classList].find((s) => nextClass.test(s));
// 名前の一部が next のクラス・ID（paging-next、-to-next、newsfeed-next など）。記事送りは除く。
const nextWord = /(?:^|[-_])next(?:$|[-_])|^next/i;
const nextToken = { test: (s: string) => nextWord.test(s) || /[a-z]Next(?:$|[-_A-Z])/.test(s) };
const articleNav = /article|entry|story/i;
const cssName = /^-{0,2}[a-zA-Z_][\w-]*$/;
function nextName(el: Element | null | undefined) {
  if (!el) return;
  if (el.id && cssName.test(el.id) && nextToken.test(el.id) && !articleNav.test(el.id))
    return "#" + el.id;
  for (const c of el.classList)
    if (cssName.test(c) && (nextClass.test(c) || (nextToken.test(c) && !articleNav.test(c))))
      return "." + c;
}
// 文字のない矢印アイコンだけのリンク（fa-chevron-right、direction-right など）。
function nextIcon(link: Element, labelled = false) {
  if (!labelled && /[\p{L}\p{N}]/u.test(link.textContent ?? "")) return;
  for (const icon of link.querySelectorAll("i,svg,span,img")) {
    const name = [...icon.classList].find(
      (c) => cssName.test(c) && /right|next|forward/i.test(c) && !/left|prev|back/i.test(c),
    );
    if (name) return icon.localName + "." + name;
  }
}

const PAGE_KEYS = /^(?:p|page|paged|pageid|pageno|pg|pn|pno|start|offset)$/i;
// 遷移先が、今のページにページ番号を足しただけの URL か（?page=2、/page/2、/2/、index_2.html）。
export function pageStep(current: string, next: string) {
  const a = new URL(current);
  const b = new URL(next);
  // http の seed から https の次ページへリンクするサイトがある。
  if (a.host !== b.host) return false;
  const base = (u: URL) =>
    u.pathname.replace(/\/(?:index|default)\.(?:html?|php|aspx?)$/i, "/").replace(/\/+$/, "");
  const query = (u: URL) =>
    [...u.searchParams]
      .filter(([k]) => !PAGE_KEYS.test(k))
      .map(([k, v]) => k + "=" + v)
      .sort()
      .join("&");
  if (query(a) !== query(b)) return false;
  const pageParam = [...b.searchParams].find(([k, v]) => PAGE_KEYS.test(k) && /^\d{1,5}$/.test(v));
  if (pageParam && base(a) === base(b)) return pageParam[1] !== a.searchParams.get(pageParam[0]);
  const stripped = base(b).replace(/(?:\/page\/?|\/p|\/|_|-)\d{1,4}(?:\.(?:html?|php))?$/i, "");
  return stripped !== base(b) && (stripped === base(a) || stripped === base(a) + "/index");
}
const current = ['[aria-current="page"]', ".current", ".active"];

function pageNumberLink(link: Element) {
  const value = link.textContent?.trim() ?? "";
  if (!/^\d+$/.test(value)) return;
  for (const selector of current) {
    for (const path of [
      selector + " + a[href]",
      "li" + selector + " + li > a[href]",
      "li:has(> " + selector + ") + li > a[href]",
    ]) {
      if (!link.matches(path)) continue;
      const prev = path.startsWith("li") ? link.parentElement : link;
      const number = prev?.previousElementSibling?.textContent?.trim();
      if (number && /^\d+$/.test(number) && Number(value) === Number(number) + 1) return path;
    }
  }
}

// 同じ URL の上下2か所のページ送りは許容する。異なる遷移先なら保留。
export function inferNextPage(page: Document): string | undefined {
  const choices = new Map<string, string[]>();
  const steps = new Set<string>();
  const host = new URL(page.URL).host;
  for (const link of page.querySelectorAll("a[href]")) {
    const dest = resolveHttpUrl(link.getAttribute("href"), page.baseURI);
    if (!dest || new URL(dest).host !== host || urlKey(dest) === urlKey(page.URL)) continue;
    if (link.closest('[hidden],[aria-disabled="true"],.disabled,[aria-current="page"]')) continue;
    const label = (
      link.getAttribute("aria-label") ||
      link.getAttribute("title") ||
      link.textContent?.trim() ||
      link.querySelector("img[alt]")?.getAttribute("alt") ||
      ""
    )
      .normalize("NFKC")
      .trim();
    const parent = link.parentElement;
    const stepped = pageStep(page.URL, dest);
    // 一部の CMS は「最後」にも rel=next を付ける。「次の記事」は記事送りだが、番号送りの先なら一覧の次ページ。
    if (/^(?:最後|最終|先頭|最初|前|last|first|prev)/i.test(label)) continue;
    if (/^(?:次の記事|次の投稿)/.test(label) && !stepped) continue;
    const marked = isNext(link) || isNext(parent);
    const context = link.closest(pager);
    const path = new URL(dest);
    const numbered =
      /(?:^|[/_-])page[/_-]?\d+|[/_]\d+\.html?$/i.test(path.pathname) ||
      [...path.searchParams.keys()].some((k) =>
        /^(?:p|page|paged|offset|start)$|\[page\]$/i.test(k),
      );
    const rel = link.matches(relation);
    const labelNext = nextLabel.test(label);
    // 名前やアイコンだけが根拠のときは、遷移先が今のページの番号送りであることを必須にする。
    const named = stepped ? (nextName(link) ?? nextName(parent) ?? nextName(parent?.parentElement)) : undefined;
    const icon = stepped && !named ? nextIcon(link, labelNext) : undefined;
    if (!context && !numbered && !stepped && !(rel && /ページ|next page/i.test(label))) continue;
    const numeric = context && !rel && !marked && !labelNext ? pageNumberLink(link) : undefined;
    if (!rel && !marked && !labelNext && !numeric && !named && !icon) continue;
    const options = choices.get(dest) ?? [];
    if (rel) {
      options.unshift(relation);
      for (const icon of ["i", "svg", "img"]) {
        if (link.querySelector(icon)) options.push(relation + ":has(" + icon + ")");
      }
    }
    if (numeric) options.push(numeric);
    if (named) {
      if (nextName(link) === named) options.push(named.startsWith("#") ? named : "a" + named);
      else if (nextName(parent) === named) options.push(named + " > a");
      else options.push(named + " a");
    }
    if (icon) options.push("a:has(" + icon + ")");
    if (marked || labelNext) {
      if (isNext(link)) options.unshift("a." + isNext(link));
      if (isNext(parent)) options.unshift("." + isNext(parent) + " > a");
      if (labelNext && link.hasAttribute("aria-label"))
        options.push("a[aria-label=" + JSON.stringify(link.getAttribute("aria-label")) + "]");
    }
    choices.set(dest, options);
    if (stepped) steps.add(dest);
  }
  // 遷移先が複数あるときは、今のページの番号送りになっている1件だけを残す（別欄の「次へ」を外す）。
  let found = [...choices].filter(([, options]) => options.length);
  if (found.length > 1) found = found.filter(([dest]) => steps.has(dest));
  if (found.length !== 1) return;
  const [dest, options] = found[0];
  if (options.includes(relation)) options.unshift(relation);
  for (const css of [...new Set(options)]) {
    const matches = [...page.querySelectorAll(css)];
    if (
      matches.length &&
      matches.every(
        (el) =>
          el.localName === "a" && resolveHttpUrl(el.getAttribute("href"), page.baseURI) === dest,
      )
    )
      return css;
  }
}
