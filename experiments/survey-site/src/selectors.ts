import { CRAWL_SITE_DEFAULTS, type CrawlList, type CrawlSite } from "../shared/crawl-site.ts";
import { parseSiteDate } from "../shared/parse-site-date.ts";
import { collectItems, resolveHttpUrl, type ListItem } from "./items.ts";

type Input = { page: Document; pageUrl: string; site: CrawlSite; crawlDate: string };

function select(row: Element, selector?: string) {
  if (!selector) return null;
  return selector.trim() === ":scope" ? row : row.querySelector(selector);
}

function text(element?: Element | null) {
  return element?.textContent?.trim() ?? "";
}

function dateText(element?: Element | null) {
  return element?.getAttribute("datetime") || text(element);
}

// 行の外の見出し・日付は、行より前に出現した最後のものを使う。
function before(row: Element, selector: string) {
  return [...row.ownerDocument.querySelectorAll(selector)].findLast((node) =>
    Boolean(row.compareDocumentPosition(node) & row.DOCUMENT_POSITION_PRECEDING),
  );
}

// 見出しから次の同じタグの直前までを、元の DOM を変更せずに切り出す。
function section(start: Element) {
  const wrapper = start.ownerDocument.createElement("div");
  wrapper.append(start.cloneNode(true));
  for (
    let node = start.nextSibling;
    node && node.nodeName !== start.nodeName;
    node = node.nextSibling
  ) {
    wrapper.append(node.cloneNode(true));
  }
  return wrapper;
}

// フォーム名や引数の一部を遷移先と誤認しない。JS は実行しない。
function literalDestination(script: string) {
  const assignment = /(?:\baction|\blocation(?:\.href)?)\s*=\s*(["'])([^"'\\]+)\1\s*(?=;|$)/;
  const call = /(?:\bopen|\blocation\.(?:assign|replace))\s*\(\s*(["'])([^"'\\]+)\1\s*(?=[,)])/;
  const path = assignment.exec(script)?.[2] ?? call.exec(script)?.[2];
  if (path) return path;
  // 独自の関数は先頭引数が明らかなパスのときだけ許す。
  return /^\s*(?:return\s+)?[\w$.]+\s*\(\s*(["'])((?:https?:\/\/|\.{0,2}\/|\?)[^"'\\]+)\1\s*(?=[,)])/.exec(
    script,
  )?.[2];
}

export function readUrl(link: Element | null, source: CrawlList["articleUrlSource"], base: string) {
  if (!link) return null;
  if (source === "data-href") return resolveHttpUrl(link.getAttribute("data-href"), base);
  const href = link.getAttribute("href");
  const url = resolveHttpUrl(href, base);
  if (source === "srcParam" && url)
    return resolveHttpUrl(new URL(url).searchParams.get("src"), url);
  if (source === "onclick" && (!url || href === "#")) {
    const path = literalDestination(link.getAttribute("onclick") ?? "");
    return resolveHttpUrl(path ?? null, base);
  }
  return url;
}

function titleForLink(row: Element, link: Element, list: CrawlList) {
  const parts = (list.titleBefore ?? []).map((selector) => text(before(row, selector)));
  if (list.allLinks && list.title) {
    const headings = list.title === ":scope" ? [row] : [...row.querySelectorAll(list.title)];
    for (const heading of headings) {
      parts.push(
        heading.contains(link)
          ? [...heading.childNodes]
              .filter((node) => node.nodeType === node.TEXT_NODE)
              .map((n) => n.textContent)
              .join(" ")
          : text(heading),
      );
    }
  }
  const cell = link.closest("td");
  if (cell && list.titleColumnHeader) {
    const header = cell.closest("table")?.querySelector("tr")?.cells[cell.cellIndex];
    if (header?.tagName === "TH") parts.push(text(header));
  }
  parts.push(list.title && !list.allLinks ? text(select(row, list.title)) : text(link));
  return parts.filter(Boolean).join(" ");
}

export function extractListItems(input: Input) {
  const { page, pageUrl, site, crawlDate } = input;
  const list = site.list ?? {};
  const base = page.baseURI || pageUrl;
  const nextPageUrl = list.nextPage
    ? readUrl(page.querySelector(list.nextPage), "href", base)
    : null;
  if (list.childLists) {
    const { items, dropped } = collectItems(list);
    const links = [...page.querySelectorAll(list.childLists)].map((el) =>
      readUrl(el, "href", base),
    );
    const childListUrls = [...new Set(links.filter((url) => url !== null))].slice(
      0,
      list.maxChildLists ?? CRAWL_SITE_DEFAULTS.listMaxChildLists,
    );
    return { items, dropped, rows: 0, childListUrls, nextPageUrl };
  }
  if (list.pageAsArticle) {
    const { items, dropped, add } = collectItems(list);
    // 詳細は同じ保存ページを再利用し、通常の記事と同じ基準で判定する。
    const article = extractArticle(input);
    add(pageUrl, article.title, article.siteDate);
    return { items, dropped, rows: 1, nextPageUrl };
  }
  return { ...extractRows(page, list, crawlDate, pageUrl), nextPageUrl };
}

// 一覧候補をサイト定義なしでも同じ抽出処理で検証できるようにする。
export function extractRows(
  page: Document,
  list: CrawlList,
  crawlDate: string,
  pageUrl = page.URL,
  sources?: Map<ListItem, Element>,
) {
  const base = page.baseURI || pageUrl;
  const { items, dropped, add } = collectItems(list);
  const rows = page.querySelectorAll(list.item ?? list.articleLink!);
  const dates = list.dateBefore ? [...page.querySelectorAll(list.dateBefore)] : [];
  let dateIndex = -1;
  let count = 0;
  for (const original of rows) {
    const row =
      list.rowAsArticle && /^H[1-6]$/.test(original.tagName) ? section(original) : original;
    while (
      dates[dateIndex + 1] &&
      original.compareDocumentPosition(dates[dateIndex + 1]) & original.DOCUMENT_POSITION_PRECEDING
    )
      dateIndex++;
    const date = select(row, list.date) ?? dates[dateIndex];
    const siteDate = parseSiteDate(dateText(date), crawlDate, { last: list.dateLast });
    const first = list.item ? select(row, list.articleLink) : row;
    if (list.rowAsArticle && !(list.followRowLinks && first)) {
      count++;
      const title = text(list.title ? select(row, list.title) : row);
      if (title) add(pageUrl, title, siteDate, { title, body: text(row) });
      continue;
    }
    const links =
      list.allLinks && first && list.item && list.articleLink !== ":scope"
        ? row.querySelectorAll(list.articleLink!)
        : [first];
    for (const link of links) {
      count++;
      const index = items.length;
      add(
        readUrl(link, list.articleUrlSource, base),
        link ? titleForLink(row, link, list) : "",
        siteDate,
      );
      // 重複や除外で落ちたリンクの見出しを、採用された記事に紐づけない。
      if (link && items[index]) sources?.set(items[index], link);
    }
  }
  return { items, dropped, rows: count };
}

export function extractArticle({ page, pageUrl, site, crawlDate }: Input) {
  const detail = site.detail;
  const hash = new URL(pageUrl).hash;
  const fragment = detail.fragmentSection && hash;
  let root = page.body;
  if (fragment) {
    const id = decodeURIComponent(hash.slice(1));
    const start = page.getElementById(id) ?? page.getElementsByName(id)[0]?.parentElement;
    if (!start) throw Error(`節が見つかりません: ${hash}`);
    root = section(start);
  }
  const heading = text(root.querySelector(detail.title));
  const title =
    heading ||
    page.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    page.title.trim();
  if (!title) throw Error("記事のタイトルを取得できません");
  const date =
    (detail.date && root.querySelector(detail.date)) || (fragment ? root.firstElementChild : null);
  const siteDate = parseSiteDate(dateText(date), crawlDate);
  for (const selector of ["script", "style", "noscript", ...(detail.exclude ?? [])]) {
    for (const element of root.querySelectorAll(selector)) element.remove();
  }
  const containers = fragment
    ? [root]
    : detail.body?.length
      ? page.querySelectorAll(detail.body.join(","))
      : [];
  const body = [...containers].map(text).join("\n").trim();
  return { title, body, siteDate, titleFromSelector: Boolean(heading) };
}
