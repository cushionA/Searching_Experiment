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
  const origin = new URL(page.URL).origin;
  for (const link of page.querySelectorAll("a[href]")) {
    const dest = resolveHttpUrl(link.getAttribute("href"), page.baseURI);
    if (!dest || new URL(dest).origin !== origin || urlKey(dest) === urlKey(page.URL)) continue;
    if (link.closest('[hidden],[aria-disabled="true"],.disabled,[aria-current="page"]')) continue;
    const label = (
      link.getAttribute("aria-label") ||
      link.getAttribute("title") ||
      link.textContent ||
      ""
    )
      .normalize("NFKC")
      .trim();
    const parent = link.parentElement;
    // 一部の CMS は「最後」にも rel=next を付ける。
    if (/^(?:最後|最終|先頭|最初|前|last|first|prev|次の記事|次の投稿)/i.test(label)) continue;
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
    if (!context && !numbered && !(rel && /ページ|next page/i.test(label))) continue;
    const numeric = context && !rel && !marked && !labelNext ? pageNumberLink(link) : undefined;
    if (!rel && !marked && !labelNext && !numeric) continue;
    const options = choices.get(dest) ?? [];
    if (rel) {
      options.unshift(relation);
      for (const icon of ["i", "svg", "img"]) {
        if (link.querySelector(icon)) options.push(relation + ":has(" + icon + ")");
      }
    }
    if (numeric) options.push(numeric);
    if (marked || labelNext) {
      if (isNext(link)) options.unshift("a." + isNext(link));
      if (isNext(parent)) options.unshift("." + isNext(parent) + " > a");
      if (labelNext && link.hasAttribute("aria-label"))
        options.push("a[aria-label=" + JSON.stringify(link.getAttribute("aria-label")) + "]");
    }
    choices.set(dest, options);
  }
  if (choices.size !== 1) return;
  const [dest, options] = [...choices][0];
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
