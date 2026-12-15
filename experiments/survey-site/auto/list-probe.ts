// 保存済み記事のURLを使わず、同じ親の下で反復する行を比較する。
import { readFile } from "node:fs/promises";
import type { CrawlList } from "../shared/crawl-site.ts";
import { urlKey } from "../shared/url-key.ts";
import { parseSiteDate } from "../shared/parse-site-date.ts";
import { toJstDateString } from "../shared/date.ts";
import { resolveHttpUrl } from "../src/items.ts";
import { documentOf, selectors, textOf } from "./dom.ts";
import { inferNextPage } from "./pagination.ts";

export const navigation =
  "header,nav,footer,aside,[role=navigation],[role=menu],[role=menubar],[role=tablist],[hidden]";
const menuName =
  /(?:^|[-_\s])(?:nav(?:igation)?|menu|breadcrumb|pager|pagination|tabs?|gnav|toolbar)(?:$|[-_\s])/i;
const control =
  /^(?:\d+|次へ?|前へ?|次のページ|前のページ|next|prev(?:ious)?|first|last|[<>«»→←…]+|\d{4}年(?:度|\d{1,2}月)?)$/i;

type Row = { item: Element; link: Element; url: string; label: string };
const headingLink = ":is(h1,h2,h3,h4,h5,h6) a[href]";

function groupsOf(page: Document) {
  const groups = new Map<Element, Map<string, Row[]>>();
  for (const link of page.querySelectorAll("a[href]")) {
    const label = textOf(link);
    const url = resolveHttpUrl(link.getAttribute("href"), page.baseURI);
    if (!label || !url || url.split("#")[0] === page.URL.split("#")[0]) continue;
    const container = link.closest("li,dd,tr,article,[role=listitem]") ?? link.parentElement;
    let item = link;
    if (container?.querySelectorAll("a[href]").length === 1) item = container;
    else if (container?.matches("article,li,[role=listitem]")) {
      // カードに画像や詳細ボタン、添付ファイルがあっても一意の見出しリンクを使う。
      const headings = container.querySelectorAll(headingLink);
      if (headings.length === 1 && textOf(headings[0])) {
        if (link !== headings[0]) continue;
        item = container;
      }
    }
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
  // 今は唯一の li でも、メニュー追加後には広すぎる。安定した親の ID・クラスを優先。
  const priority = (css: string) => Number(!/^[.#][\w-]+ > /.test(css));
  for (const css of [...choices].sort((a, b) => priority(a) - priority(b) || a.length - b.length)) {
    const matched = page.querySelectorAll(css);
    if (matched.length === rows.length && rows.every((r, i) => matched[i] === r.item)) return css;
  }
}

function assess(rows: Row[], crawlDate: string, shared: number) {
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

// 文字や装飾を無視して、行から記事リンクに至るタグ列が同じものを数える。
// 同一 URL の表記違いと同じラベルの反復だけでは記事の根拠にしない。
function distinctRows(rows: Row[], otherUrls: Set<string>) {
  const byUrl = new Map<string, Row>();
  for (const row of rows) byUrl.set(urlKey(row.url), row);
  const paths = new Map<string, Set<string>>();
  let sharedCount = 0;
  for (const [url, row] of byUrl) {
    if (otherUrls.has(url)) {
      sharedCount++;
      continue;
    }
    if (control.test(row.label.normalize("NFKC"))) continue;
    const tags = [];
    for (let el: Element | null = row.link; el; el = el.parentElement) {
      tags.push(el.localName);
      if (el === row.item) break;
    }
    const path = tags.reverse().join(">");
    const labels = paths.get(path) ?? new Set<string>();
    labels.add(row.label);
    paths.set(path, labels);
  }
  const residual = byUrl.size - sharedCount;
  const repeated = Math.max(0, ...[...paths.values()].map((labels) => labels.size));
  return { sharedCount, residual, repeated, uniqueCount: byUrl.size };
}

// 関連記事など、URL だけ入れ替わる共通欄の候補。行から近い安定した
// ID・クラスとタグ列を結び、単に ul > li があるだけでは共通欄と決めない。
function layoutKeys(rows: Row[]) {
  const keys: string[] = [];
  let path = "";
  let el: Element | null = rows[0].item;
  for (let depth = 0; el && depth <= 3 && el.localName !== "body"; depth++, el = el.parentElement) {
    path = el.localName + path;
    for (const marker of selectors(el).filter((s) => /^[.#][\w-]+$/.test(s))) {
      keys.push(marker + " " + path);
    }
    path = ">" + path;
  }
  return keys;
}

export function probeList(
  page: Document,
  crawlDate: string,
  mode: "repeat" | "context" | "residual" | "distinct" = "distinct",
  reference?: Document,
) {
  const compare = (mode === "distinct" || mode === "residual") && reference !== undefined;
  const key = (url: string) => (compare ? urlKey(url) : url);
  const otherUrls = new Set<string>();
  if (reference) {
    if (
      new URL(page.URL).origin !== new URL(reference.URL).origin ||
      urlKey(page.URL) === urlKey(reference.URL)
    )
      throw Error("比較には同じ origin の別ページを指定してください");
    for (const link of reference.querySelectorAll("a[href]")) {
      const url = resolveHttpUrl(link.getAttribute("href"), reference.baseURI);
      if (url) otherUrls.add(key(url));
    }
  }
  const layouts = new Set(
    reference && mode === "distinct" ? groupsOf(reference).flatMap(layoutKeys) : [],
  );
  const groups = groupsOf(page).map((rows) => {
    const evidence = compare ? distinctRows(rows, otherUrls) : undefined;
    const shared = evidence
      ? evidence.sharedCount / evidence.uniqueCount
      : rows.filter((r) => otherUrls.has(r.url)).length / rows.length;
    const sharedLayout = layouts.size > 0 && layoutKeys(rows).some((key) => layouts.has(key));
    const base = assess(rows, crawlDate, shared);
    if (sharedLayout && base.dated === 0) base.score -= 2;
    return { rows, ...base, evidence, sharedLayout, bonus: 0 };
  });
  // 共通の反復ブロックが見えない比較ページ（空ページ等）で全候補を加点しない。
  const commonBlock = groups.some(
    (g) => g.evidence && g.evidence.sharedCount >= 3 && g.shared >= 0.6,
  );
  if (commonBlock) {
    for (const group of groups) {
      const e = group.evidence;
      if (!e || group.sharedLayout || group.nav || group.menu || group.controls > 0.25) continue;
      if (
        e.repeated >= 3 &&
        e.repeated >= e.uniqueCount / 2 &&
        e.repeated >= (e.residual * 2) / 3
      ) {
        group.bonus = (2.2 * e.repeated) / e.residual;
        group.score += group.bonus;
      }
    }
  }
  groups.sort((a, b) => (mode === "repeat" ? b.count - a.count : b.score - a.score));
  const [top, second] = groups;
  const candidates = groups
    .slice(0, 4)
    .map(({ rows, ...stats }) => ({
      ...stats,
      example: rows[0].url,
      urls: [...new Set(rows.map((r) => r.url))].slice(0, 5),
    }));
  const nextPage = inferNextPage(page);
  const skip = (reason: string) => ({ list: null, reason, candidates, nextPage });
  if (!top) return skip("反復する3件以上のリンクなし");
  if (mode !== "repeat") {
    if (top.score < 2.5) return skip("記事一覧の根拠が弱い");
    if (second && top.score - second.score < 0.8) return skip("複数の一覧が拮抗");
  }
  // 差分が根拠でも抽出対象は元の行全体。比較ページに再掲された記事を落とさない。
  const item = scopedSelector(page, top.rows);
  if (!item) return skip("この一覧だけを選べるCSSなし");
  const articleLink = [":scope", headingLink, "a[href]"].find((css) =>
    top.rows.every(({ item, link }) =>
      css === ":scope"
        ? item === link
        : item.querySelector(css) === link && item.querySelectorAll(css).length === 1,
    ),
  );
  if (!articleLink) return skip("全行で記事リンクを一意に選べるCSSなし");
  const list: CrawlList = {
    item,
    articleLink,
    date: top.date,
    ...(nextPage && { nextPage }),
  };
  return { list, reason: null, candidates, nextPage };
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
  console.log(JSON.stringify(probeList(page, date, "distinct", reference), null, 2));
}
