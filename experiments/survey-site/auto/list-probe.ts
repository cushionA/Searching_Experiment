// 保存済み記事のURLを使わず、同じ親の下で反復する行を比較する。
import { readFile } from "node:fs/promises";
import type { CrawlList } from "../shared/crawl-site.ts";
import { parseSiteDate } from "../shared/parse-site-date.ts";
import { toJstDateString } from "../shared/date.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { documentOf, selectors, textOf } from "./dom.ts";

export const navigation =
  "header,nav,footer,aside,[role=navigation],[role=menu],[role=menubar],[role=tablist],[hidden]";
const menuName =
  /(?:^|[-_\s])(?:nav(?:igation)?|menu|breadcrumb|pager|pagination|tabs?|gnav|toolbar)(?:$|[-_\s])/i;
const control =
  /^(?:\d+|次へ?|前へ?|次のページ|前のページ|next|prev(?:ious)?|first|last|[<>«»→←…]+|\d{4}年(?:度|\d{1,2}月)?)$/i;

type Row = { item: Element; link: Element; url: string; label: string };
function groupsOf(page: Document) {
  const groups = new Map<Element, Map<string, Row[]>>();
  for (const link of page.querySelectorAll("a[href]")) {
    const label = textOf(link);
    const url = resolveHttpUrl(link.getAttribute("href"), page.baseURI);
    if (!label || !url || url.split("#")[0] === page.URL.split("#")[0]) continue;
    const container = link.closest("li,dd,tr,article") ?? link.parentElement;
    const item = container && container.querySelectorAll("a[href]").length === 1 ? container : link;
    const parent = item.parentElement;
    if (!parent) continue;
    const group = groups.get(parent) ?? new Map<string, Row[]>();
    const rows = group.get(item.localName) ?? [];
    rows.push({ item, link, url, label });
    group.set(item.localName, rows);
    groups.set(parent, group);
  }
  return [...groups.values()]
    .flatMap((g) => [...g.values()])
    .filter((rows) => new Set(rows.map((r) => r.url)).size >= 3);
}

function scopedSelector(page: Document, rows: Row[]) {
  const item = rows[0].item;
  const choices = new Set(selectors(item));
  // li だけだと、採点から外したメニューまで本番の抽出に戻ってしまう。
  const parent = item.parentElement!;
  for (const css of selectors(parent)) choices.add(css + " > " + item.localName);
  for (const css of [...choices].sort((a, b) => a.length - b.length)) {
    const matched = page.querySelectorAll(css);
    if (matched.length === rows.length && rows.every((r, i) => matched[i] === r.item)) return css;
  }
}

function assess(rows: Row[], crawlDate: string, otherUrls: Set<string>) {
  const parent = rows[0].item.parentElement!;
  const dates = rows.map(({ item }) => {
    for (const el of item.querySelectorAll("time,[datetime],.date,span,td")) {
      const value = parseSiteDate(el.getAttribute("datetime") || textOf(el), crawlDate);
      if (value) return { el, value };
    }
  });
  const known = dates.flatMap((d) => (d ? [d.value] : []));
  const dated = known.length / rows.length;
  const descending = new Set(known).size >= 2 && known.every((d, i) => !i || d <= known[i - 1]);
  const nav = Boolean(parent.closest(navigation));
  let menu = false;
  for (let p: Element | null = parent; p; p = p.parentElement) {
    if (menuName.test(p.id + " " + p.className)) menu = true;
  }
  const main = Boolean(parent.closest("main,[role=main]"));
  const controls = rows.filter((r) => control.test(r.label.normalize("NFKC"))).length / rows.length;
  const titles = rows.filter((r) => r.label.length >= 12).length / rows.length;
  const count = rows.length;
  const shared = rows.filter((r) => otherUrls.has(r.url)).length / count;
  // 数が多いことだけで巨大なメニューが勝たないよう、件数の寄与は飽和させる。
  const score =
    Math.min(1, count / 6) +
    3 * dated +
    Number(descending) +
    2 * titles +
    Number(main) -
    7 * Number(nav) -
    3 * Number(menu) -
    4 * controls -
    (shared >= 0.8 ? 3 : 0);
  const first = dates.find((d) => d);
  const date =
    first &&
    selectors(first.el).find((s) =>
      rows.every(({ item }, i) => !dates[i] || item.querySelector(s) === dates[i]?.el),
    );
  return { score, date, count, dated, descending, nav, menu, main, controls, titles, shared };
}

export function probeList(
  page: Document,
  crawlDate: string,
  mode: "repeat" | "context" = "context",
  reference?: Document,
) {
  const otherUrls = new Set<string>();
  if (reference) {
    if (new URL(page.URL).origin !== new URL(reference.URL).origin || page.URL === reference.URL)
      throw Error("比較には同じ origin の別ページを指定してください");
    for (const link of reference.querySelectorAll("a[href]")) {
      const url = resolveHttpUrl(link.getAttribute("href"), reference.baseURI);
      if (url) otherUrls.add(url);
    }
  }
  const groups = groupsOf(page).map((rows) => ({ rows, ...assess(rows, crawlDate, otherUrls) }));
  groups.sort((a, b) => (mode === "repeat" ? b.count - a.count : b.score - a.score));
  const [top, second] = groups;
  const candidates = groups
    .slice(0, 4)
    .map(({ rows, ...stats }) => ({ ...stats, example: rows[0].url }));
  const skip = (reason: string) => ({ list: null, reason, candidates });
  if (!top) return skip("反復する3件以上のリンクなし");
  if (mode === "context") {
    if (top.score < 2.5) return skip("記事一覧の根拠が弱い");
    if (second && top.score - second.score < 0.8) return skip("複数の一覧が拮抗");
  }
  const item = scopedSelector(page, top.rows);
  if (!item) return skip("この一覧だけを選べるCSSなし");
  const list: CrawlList = {
    item,
    articleLink: top.rows[0].item === top.rows[0].link ? ":scope" : "a[href]",
    date: top.date,
  };
  return { list, reason: null, candidates };
}

if (import.meta.main) {
  const [file, url, date = toJstDateString(new Date()), otherFile, otherUrl] =
    process.argv.slice(2);
  if (!file || !url || !!otherFile !== !!otherUrl)
    throw Error("npm run survey:list -- 保存HTML 元のURL [YYYY-MM-DD [比較HTML 比較URL]]");
  const page = documentOf({ html: await readFile(file, "utf8"), url });
  const reference = otherFile
    ? documentOf({ html: await readFile(otherFile, "utf8"), url: otherUrl })
    : undefined;
  console.log(JSON.stringify(probeList(page, date, "context", reference), null, 2));
}
