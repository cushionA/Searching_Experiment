import type { CrawlList } from "../../shared/crawl-site.ts";
import { parseSiteDate } from "../../shared/parse-site-date.ts";
import { listDedupeKey } from "../../src/items.ts";
import { readUrl } from "../../src/selectors.ts";
import { selectors, textOf } from "../dom.ts";
import { features, linkCandidates, ruleScore } from "./links.ts";

export type Candidate = {
  list: CrawlList;
  urls: string[];
  rule: number;
  kind: "path" | "attribute" | "repeat" | "column" | "fragment";
  x?: ReturnType<typeof features>;
};

// 兄弟ブロックの先頭からの相対位置もパスに含め、dt,dd と dd,dt を区別する。
export function paths(node: Element, depth: number) {
  const result = new Set<string>();
  function visit(el: Element, prefix: string, rest: number) {
    const path = prefix + "/" + el.localName;
    result.add(path);
    if (rest > 0) for (const child of el.children) visit(child, path, rest - 1);
  }
  visit(node, "", depth);
  return result;
}

export function jaccard(a: Set<string>, b: Set<string>) {
  let both = 0;
  for (const path of a) if (b.has(path)) both++;
  return both / (a.size + b.size - both || 1);
}

const anchor = "a[href]";
const names = (el: Element) => selectors(el).filter((s) => /^[.#][\w-]+$/.test(s));

function regions(parent: Element, crawlDate: string) {
  const children = [...parent.children];
  const signatures = children.map((el) => paths(el, 3));
  const groups = new Map<string, { row: Element; before?: string }>();
  const dates = children.map((el) => {
    const value = textOf(el);
    return value.length <= 40 && !el.querySelector(anchor) && parseSiteDate(value, crawlDate);
  });
  // 全開始位置で隣接する2ブロックを照合。先頭の見出しや途中の広告を飛ばせる。
  for (let k = 1; k <= 3; k++) {
    for (let i = 0; i + 2 * k <= children.length; i++) {
      const block = (start: number) =>
        new Set(signatures.slice(start, start + k).flatMap((set, j) => [...set].map((s) => j + s)));
      if (jaccard(block(i), block(i + k)) < 0.7) continue;
      for (let j = 0; j < k; j++) {
        const row = children[i + j];
        if (!row.matches(anchor) && !row.querySelector(anchor)) continue;
        let before;
        for (let p = j - 1; p >= 0; p--) {
          const date = children[i + p];
          if (
            date.localName === row.localName ||
            date.localName !== children[i + k + p].localName ||
            !dates[i + p] ||
            !dates[i + k + p]
          )
            continue;
          before = date.localName;
          break;
        }
        if (k > 1 && !before && children[i].localName === children[i + 1].localName) continue;
        const key = row.localName;
        if (before || !groups.has(key)) groups.set(key, { row, before });
      }
    }
  }
  return groups.values();
}

function scopes(parent: Element) {
  const result = new Set<string>();
  let suffix = "";
  for (let el: Element | null = parent; el && el.localName !== "body"; el = el.parentElement) {
    const heading = el.previousElementSibling;
    if (heading && /^h[1-6]$/.test(heading.localName)) {
      for (const name of names(heading)) result.add(name + " + " + el.localName + suffix);
    }
    for (const name of names(el).slice(0, 2)) result.add(name + suffix);
    if (result.size >= 3 || suffix.split(">").length >= 4) break;
    suffix = " > " + el.localName + suffix;
  }
  if (!result.size || /^(tbody|table|dl)$/.test(parent.localName)) result.add(parent.localName);
  return result;
}

export function listOptions(page: Document, crawlDate: string, base = linkCandidates(page)) {
  const results = new Map<string, Candidate>();
  for (const { css, urls, rule, x } of base) {
    results.set(JSON.stringify(urls), { list: { articleLink: css }, urls, rule, kind: "path", x });
  }
  const tried = new Set<string>();
  function offer(list: CrawlList, kind: Candidate["kind"]) {
    const key = JSON.stringify(list);
    if (tried.has(key)) return;
    tried.add(key);
    const rows = [...page.querySelectorAll(list.item ?? list.articleLink!)];
    if (!rows.length) return;
    const nodes =
      !list.item || list.articleLink === ":scope"
        ? rows
        : rows.flatMap((row) =>
            list.allLinks
              ? [...row.querySelectorAll(list.articleLink!)]
              : [row.querySelector(list.articleLink!)],
          );
    const links = [];
    for (const node of nodes) {
      if (!node) continue;
      const href = readUrl(node, list.articleUrlSource, page.baseURI);
      if (!href) continue;
      links.push({ node, url: new URL(href), key: listDedupeKey(href), label: textOf(node) });
    }
    if (!links.length) return;
    const root = rows[0].parentElement!;
    const hasFragment = links.some((l) => l.url.hash);
    const unique = new Set(links.map((l) => l.key)).size;
    for (const keep of hasFragment ? [false, true] : [false]) {
      const urls = [...new Set(links.map((l) => l.key + (keep ? l.url.hash : "")))];
      if (urls.length < 2 && kind !== "attribute") continue;
      const signature = JSON.stringify(urls);
      const previous = results.get(signature);
      // 同じURL列なら、行外の日付まで読める定義を優先する。
      if (previous && (!list.dateBefore || previous.list.dateBefore)) continue;
      const x = features({ root, links, path: list.articleLink! });
      if (list.dateBefore) x.dated = 1;
      // 容易に部分集合になる列・行の案より、同じタグ列で揃う案を優先する。
      const penalty = (kind === "attribute" ? 0 : 1) + (urls.length < 3 ? 1 : 0);
      const fragmentBonus = keep ? (urls.length > unique ? 0.5 : -0.5) : 0;
      const rule = Math.max(previous?.rule ?? -Infinity, ruleScore(x) - penalty + fragmentBonus);
      results.set(signature, {
        list: keep ? { ...list, keepFragment: true } : list,
        urls,
        rule,
        kind: keep ? "fragment" : kind,
        x,
      });
    }
  }

  for (const source of ["onclick", "data-href"] as const) {
    for (const node of page.querySelectorAll("[" + source + "]")) {
      if (!readUrl(node, source, page.baseURI)) continue;
      const heading = node.querySelector("h2,h3")?.localName;
      for (const name of [...names(node), node.localName]) {
        const css = name + "[" + source + "]";
        offer(
          heading
            ? { item: css, articleLink: ":scope", title: heading, articleUrlSource: source }
            : { articleLink: css, articleUrlSource: source },
          "attribute",
        );
      }
    }
  }

  const parents = new Set<Element>();
  for (const node of page.querySelectorAll(anchor)) {
    for (
      let row: Element | null = node;
      row?.parentElement && row !== page.body;
      row = row.parentElement
    ) {
      if (row.parentElement.childElementCount >= 2) parents.add(row.parentElement);
    }
  }
  for (const parent of parents) {
    for (const { row, before } of regions(parent, crawlDate)) {
      const tag = row.localName;
      const articleLink = row.matches(anchor) ? ":scope" : anchor;
      // リストの深さが途中で変わるページでは上位の共通枠でも束ねる。
      if (tag === "li" || tag === "p") {
        for (
          let el = parent.parentElement, depth = 0;
          el && depth < 3;
          el = el.parentElement, depth++
        ) {
          const name = names(el)[0];
          if (!name) continue;
          offer({ item: name + " " + tag, articleLink }, "repeat");
          if (el.querySelector('a[href$=".pdf" i]'))
            offer({ item: name + " " + tag, articleLink: 'a[href$=".pdf" i]' }, "column");
        }
      }
      const columns = new Set<number>();
      if (tag === "tr") {
        for (const a of parent.querySelectorAll("td a[href]")) {
          const cell = a.closest("td")!;
          if (cell.parentElement?.parentElement === parent) columns.add(cell.cellIndex + 1);
        }
      }
      for (const scope of scopes(parent)) {
        const item = scope + " > " + tag;
        const dateBefore = before ? scope + " > " + before : undefined;
        offer({ item, articleLink, dateBefore }, "repeat");
        if (articleLink === ":scope") continue;
        offer({ item, articleLink, dateBefore, allLinks: true }, "repeat");
        if (tag === "tr") {
          offer({ item, articleLink: "a[href]:not(:empty)" }, "column");
          if (columns.size > 1)
            for (const col of columns) {
              const cell = "td:nth-child(" + col + ") a[href]";
              offer({ item, articleLink: cell }, "column");
              offer({ item, articleLink: cell + '[href$=".pdf" i]' }, "column");
            }
          offer({ item, articleLink: 'a[href$=".pdf" i]' }, "column");
        }
      }
      for (const name of names(row)) offer({ item: tag + name, articleLink }, "repeat");
    }
  }
  // 同点付近では、少数の抜粋よりも多くの固有URLを説明できる候補を優先する。
  for (const option of results.values()) option.rule += 0.35 * Math.log1p(option.urls.length);
  return [...results.values()].sort((a, b) => b.rule - a.rule);
}
